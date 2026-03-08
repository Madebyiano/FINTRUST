import Database from 'better-sqlite3';
import { join } from 'path';

const db = new Database('leramot.db');

// Initialize schema
db.exec(`
  CREATE TABLE IF NOT EXISTS applications (
    id TEXT PRIMARY KEY,
    amount REAL NOT NULL,
    fundingSource TEXT,
    firstName TEXT NOT NULL,
    lastName TEXT NOT NULL,
    birthday TEXT,
    email TEXT,
    phoneNumber TEXT NOT NULL,
    idNumber TEXT NOT NULL,
    status TEXT DEFAULT 'pending',
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS payments (
    checkoutRequestID TEXT PRIMARY KEY,
    applicationId TEXT,
    amount REAL NOT NULL,
    status TEXT DEFAULT 'pending',
    mpesaReceiptNumber TEXT,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (applicationId) REFERENCES applications(id)
  );
`);

export default db;
