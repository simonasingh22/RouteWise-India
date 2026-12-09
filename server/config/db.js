const mongoose = require('mongoose');

const isAtlasUri = (uri) => {
  if (typeof uri !== 'string') {
    return false;
  }

  try {
    const parsedUri = new URL(uri);
    return (
      parsedUri.protocol === 'mongodb+srv:' ||
      parsedUri.hostname === 'mongodb.net' ||
      parsedUri.hostname.endsWith('.mongodb.net')
    );
  } catch {
    return false;
  }
};

const getConnectionOptions = (uri) => {
  const atlasConnection = isAtlasUri(uri);
  const options = {
    autoIndex: !atlasConnection,
    autoCreate: !atlasConnection,
    serverSelectionTimeoutMS: 5000,
  };

  if (atlasConnection) {
    Object.assign(options, {
      tls: true,
      tlsAllowInvalidCertificates: false,
      tlsAllowInvalidHostnames: false,
    });
  }

  return options;
};

const startupOptions = getConnectionOptions(process.env.MONGO_URI);
mongoose.set('autoIndex', startupOptions.autoIndex);
mongoose.set('autoCreate', startupOptions.autoCreate);

const connectDB = async () => {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error('MONGO_URI is required.');
  }

  const conn = await mongoose.connect(uri, getConnectionOptions(uri));
  console.log(`✅ MongoDB connected: ${conn.connection.host}`);
  return conn;
};

module.exports = connectDB;
