require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const AWS = require('aws-sdk');
const jwt = require('jsonwebtoken');

const app = express();
const PORT = process.env.PORT || 3000;
// Simple in-memory log store
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', 'http://localhost:5500'); // or '*' for dev
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400'); // cache preflight for 24h

  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});


// Configures AWS
AWS.config.update({
  accessKeyId: process.env.AWS_ACCESS_KEY_ID,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  region: process.env.AWS_REGION
});

const s3 = new AWS.S3();
const BUCKET = process.env.S3_BUCKET;

// ---------------------------
// Body parser / CORS config
// ---------------------------
// Increase limits to allow larger encrypted payloads (e.g. big MP3/DOCX files base64-encoded)
app.use(cors());
app.use(bodyParser.json({ limit: '200mb' }));
app.use(bodyParser.urlencoded({ limit: '200mb', extended: true }));

// If you prefer express built-ins instead of body-parser, use:
// app.use(express.json({ limit: '200mb' }));
// app.use(express.urlencoded({ limit: '200mb', extended: true }));

// Simple JWT auth middleware (demo)
function authenticate(req, res, next) {
  const auth = req.headers.authorization || "";
  const parts = auth.split(" ");

  if (parts.length !== 2 || parts[0] !== "Bearer") {
    return res.status(401).json({ message: "Missing or invalid Authorization header" });
  }

  const token = parts[1];

  try {
    // For demo we decode token without verifying signature.
    // In production verify signature using JWKs or Cognito library.
    const decoded = jwt.decode(token);

    if (!decoded || !decoded.sub) {
      return res.status(401).json({ message: "Invalid token" });
    }

    req.userId = decoded.sub; // Cognito user ID (sub)
    next();
  } catch (err) {
    console.error("JWT decode error:", err);
    return res.status(401).json({ message: "Token decode error" });
  }
}

// POST /uploadEncrypted -> save encrypted data to S3
app.post('/uploadEncrypted', authenticate, async (req, res) => {
  const userId = req.userId;
  const { fileName, encryptedData } = req.body;

  if (!fileName || !encryptedData) {
    return res.status(400).json({ message: 'Missing fileName or encryptedData' });
  }

  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const key = `users/${userId}/encrypted/${safeName}.json`;

  const params = {
    Bucket: BUCKET,
    Key: key,
    Body: JSON.stringify(encryptedData),
    ContentType: 'application/json'
  };

  try {
    await s3.putObject(params).promise();
    return res.json({ fileId: safeName, message: 'File stored successfully in S3' });
  } catch (err) {
    console.error('Error uploading to S3:', err);
    return res.status(500).json({ message: 'Error uploading file' });
  }
});

// GET /files -> list files from S3 (per-user)
app.get('/files', authenticate, async (req, res) => {
  const userId = req.userId;

  const params = {
    Bucket: BUCKET,
    Prefix: `users/${userId}/encrypted/`
  };

  try {
    const data = await s3.listObjectsV2(params).promise();
    const files = (data.Contents || [])
      .map(obj => obj.Key)
      .filter(key => key.endsWith('.json'))
      .map(key =>
        key
          .replace(`users/${userId}/encrypted/`, '')
          .replace('.json', '')
      );

    res.json({ files });
  } catch (err) {
    console.error('Error listing S3 objects:', err);
    res.status(500).json({ message: 'Error listing files' });
  }
});

// GET /files/:id -> get one encrypted file from S3
app.get('/files/:id', authenticate, async (req, res) => {
  const userId = req.userId;
  const id = req.params.id;
  const key = `users/${userId}/encrypted/${id}.json`;

  const params = {
    Bucket: BUCKET,
    Key: key
  };

  try {
    const data = await s3.getObject(params).promise();
    const json = JSON.parse(data.Body.toString('utf-8'));
    res.json(json);
  } catch (err) {
    console.error('Error getting S3 object:', err);
    if (err.code === 'NoSuchKey') {
      return res.status(404).json({ message: 'File not found' });
    }
    res.status(500).json({ message: 'Error reading file' });
  }
});

// DELETE /files/:id -> delete user's encrypted file
app.delete('/files/:id', authenticate, async (req, res) => {
  const userId = req.userId;
  const id = req.params.id;

  const key = `users/${userId}/encrypted/${id}.json`;

  const params = {
    Bucket: BUCKET,
    Key: key,
  };

  try {
    await s3.deleteObject(params).promise();
    return res.json({ message: 'File deleted successfully' });
  } catch (err) {
    console.error("Delete error:", err);
    return res.status(500).json({ message: 'Error deleting file' });
  }
});

// ---------------------------
// Activity Logs (S3-based)
// ---------------------------

// ---------- Simple Activity Log (in-memory, dev only) ----------
 // top-level in file (or add here if not present)

const activityLogs = [];
app.post('/log', (req, res) => {
  try {
    const now = new Date().toISOString();
    const body = req.body || {};
    const entry = {
      timestamp: now,
      event: body.event || 'unknown',
      details: body.details || {},
      // record a little user identifier if available
      authPreview: (req.headers.authorization || '').slice(0, 64) // short preview
    };

    // push into in-memory array
    activityLogs.push(entry);

    // also log to server console so it's obvious it arrived
    console.log('📌 ACTIVITY LOG: ', JSON.stringify(entry));

    return res.json({ ok: true });
  } catch (err) {
    console.error('Error in /log:', err);
    return res.status(500).json({ ok: false, error: 'server error' });
  }
});

app.get('/logs', (req, res) => {
  try {
    // return newest-first
    const out = activityLogs.slice().reverse();
    return res.json(out);
  } catch (err) {
    console.error('Error in /logs:', err);
    return res.status(500).json({ ok: false, error: 'server error' });
  }
});

app.listen(PORT, () => {
  console.log(`Backend running on http://localhost:${PORT}`);
});
