import express from 'express';
import mongoose from 'mongoose';
import router from './router.js';
import fileUpload from 'express-fileupload';

const DB_URL = process.env.DB_URL;
const port = process.env.PORT || 5050;

export async function connectToMongoDB() {
  if (!DB_URL) {
    throw new Error('DB_URL is not set. Create a .env file (see .env.example).');
  }
  await mongoose.connect(DB_URL);
  console.log('You successfully connected to MongoDB!');
}

// Call this only when your application terminates
export async function disconnectFromMongoDB() {
  await mongoose.disconnect();
}

const app = express();

app.use(express.json());
app.use(express.static('static'));
app.use(fileUpload({}));
app.use('/api', router);

async function startApp() {
  try {
    await connectToMongoDB();
    app.listen(port, (err) => {
      if (err) throw err;
      console.log(`Listening on port ${port}`);
    });
  } catch (err) {
    console.error('Failed to start the app:', err.message);
    process.exit(1);
  }
}

startApp();
