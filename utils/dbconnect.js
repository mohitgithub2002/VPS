import mongoose from 'mongoose';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/school-management';

async function connectDB() {
  try {
    if (mongoose.connections[0].readyState) {
      return mongoose.connection;
    }
    
    // Fail fast instead of hanging ~30s when MongoDB is unreachable.
    await mongoose.connect(MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 5000
    });
    
    console.log('MongoDB connected successfully');
    return mongoose.connection;
    
  } catch (error) {
    console.error('MongoDB connection error:', error);
    throw error;
  }
}

export default connectDB;
