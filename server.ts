import express from 'express';
import { createServer as createViteServer } from 'vite';
import axios from 'axios';
import cors from 'cors';
import bodyParser from 'body-parser';
import db from './database';

const app = express();
const PORT = 3000;

app.use(cors());
app.use(bodyParser.json());

// M-PESA Daraja API Helper Functions
async function getMpesaAccessToken() {
  const consumerKey = process.env.MPESA_CONSUMER_KEY;
  const consumerSecret = process.env.MPESA_CONSUMER_SECRET;
  
  if (!consumerKey || !consumerSecret) {
    console.error('M-PESA credentials missing');
    return null;
  }

  const auth = Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64');
  const url = process.env.MPESA_ENV === 'production' 
    ? 'https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials'
    : 'https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials';

  try {
    const response = await axios.get(url, {
      headers: { Authorization: `Basic ${auth}` }
    });
    return response.data.access_token;
  } catch (error) {
    console.error('Error getting M-PESA access token:', error);
    return null;
  }
}

// API Routes
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.post('/api/applications', (req, res) => {
  const appData = req.body;
  const id = Math.random().toString(36).substr(2, 9);
  
  try {
    const stmt = db.prepare(`
      INSERT INTO applications (id, amount, fundingSource, firstName, lastName, birthday, email, phoneNumber, idNumber)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    stmt.run(
      id,
      appData.amount,
      appData.fundingSource,
      appData.firstName,
      appData.lastName,
      appData.birthday,
      appData.email,
      appData.phoneNumber,
      appData.idNumber
    );
    
    res.status(201).json({ message: 'Application received', id });
  } catch (error) {
    console.error('Database error:', error);
    res.status(500).json({ error: 'Failed to save application' });
  }
});

app.post('/api/mpesa/stkpush', async (req, res) => {
  const { phoneNumber, amount, accountReference, applicationData } = req.body;
  
  // Format phone number to 254XXXXXXXXX
  let formattedPhone = phoneNumber.replace(/\D/g, '');
  if (formattedPhone.startsWith('0')) formattedPhone = '254' + formattedPhone.substring(1);
  if (formattedPhone.startsWith('7') || formattedPhone.startsWith('1')) formattedPhone = '254' + formattedPhone;
  if (formattedPhone.startsWith('+')) formattedPhone = formattedPhone.substring(1);
  
  const accessToken = await getMpesaAccessToken();
  if (!accessToken) {
    return res.status(500).json({ error: 'Failed to authenticate with M-PESA. Check your credentials.' });
  }

  const timestamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const shortCode = process.env.MPESA_SHORTCODE || '3090761';
  const passkey = process.env.MPESA_PASSKEY || 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919';
  const password = Buffer.from(`${shortCode}${passkey}${timestamp}`).toString('base64');

  const url = process.env.MPESA_ENV === 'production'
    ? 'https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest'
    : 'https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest';

  const callbackUrl = process.env.MPESA_CALLBACK_URL || (process.env.APP_URL ? `${process.env.APP_URL}/api/mpesa/callback` : 'https://example.com/api/mpesa/callback');

  try {
    const response = await axios.post(url, {
      BusinessShortCode: shortCode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: 'CustomerBuyGoodsOnline',
      Amount: amount,
      PartyA: formattedPhone,
      PartyB: shortCode,
      PhoneNumber: formattedPhone,
      CallBackURL: callbackUrl,
      AccountReference: accountReference || 'LeramotLenders',
      TransactionDesc: 'Loan Application Fee'
    }, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    const checkoutRequestID = response.data.CheckoutRequestID;
    
    // Save application and payment to DB
    const applicationId = Math.random().toString(36).substr(2, 9);
    
    db.transaction(() => {
      // Save application
      const appStmt = db.prepare(`
        INSERT INTO applications (id, amount, fundingSource, firstName, lastName, birthday, email, phoneNumber, idNumber)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      appStmt.run(
        applicationId,
        applicationData.amount,
        applicationData.fundingSource,
        applicationData.firstName,
        applicationData.lastName,
        applicationData.birthday,
        applicationData.email,
        applicationData.phoneNumber,
        applicationData.idNumber
      );

      // Save payment
      const payStmt = db.prepare(`
        INSERT INTO payments (checkoutRequestID, applicationId, amount, status)
        VALUES (?, ?, ?, ?)
      `);
      payStmt.run(checkoutRequestID, applicationId, amount, 'pending');
    })();

    res.json({ 
      message: 'STK Push initiated', 
      checkoutRequestID,
      customerMessage: response.data.CustomerMessage 
    });
  } catch (error: any) {
    console.error('M-PESA STK Push Error:', error.response?.data || error.message);
    res.status(500).json({ error: 'Failed to initiate STK Push', details: error.response?.data });
  }
});

// Callback endpoint for Safaricom
app.post('/api/mpesa/callback', (req, res) => {
  const { Body } = req.body;
  const stkCallback = Body.stkCallback;
  const checkoutRequestID = stkCallback.CheckoutRequestID;
  const resultCode = stkCallback.ResultCode;

  const status = resultCode === 0 ? 'success' : 'failed';
  const mpesaReceiptNumber = resultCode === 0 
    ? stkCallback.CallbackMetadata?.Item.find((i: any) => i.Name === 'MpesaReceiptNumber')?.Value 
    : null;

  try {
    const stmt = db.prepare(`
      UPDATE payments 
      SET status = ?, mpesaReceiptNumber = ?, updatedAt = CURRENT_TIMESTAMP 
      WHERE checkoutRequestID = ?
    `);
    stmt.run(status, mpesaReceiptNumber, checkoutRequestID);
    
    console.log(`Payment ${status} for ${checkoutRequestID}`);
  } catch (error) {
    console.error('Callback database error:', error);
  }

  res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

// Status polling endpoint
app.get('/api/mpesa/status/:checkoutRequestID', (req, res) => {
  const { checkoutRequestID } = req.params;
  
  try {
    const payment = db.prepare('SELECT * FROM payments WHERE checkoutRequestID = ?').get(checkoutRequestID) as any;
    
    if (!payment) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    res.json(payment);
  } catch (error) {
    console.error('Status polling database error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Vite middleware for development
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static('dist'));
    app.get('*', (req, res) => {
      res.sendFile('dist/index.html', { root: '.' });
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
