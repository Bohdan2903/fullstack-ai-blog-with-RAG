import mongoose from 'mongoose';
import { createApp } from './app.js';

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

const app = createApp();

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
