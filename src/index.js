/**
 * Mediasoup SFU Server for IMSMeet
 * Designed for Apache + PM2 deployment
 */

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const config = require('./config/mediasoup.config');
const WorkerManager = require('./lib/WorkerManager');
const Room = require('./lib/Room');

// Initialize Express
const app = express();
app.use(cors(config.server.cors));
app.use(express.json());

// API Secret middleware
const validateApiSecret = (req, res, next) => {
  const secret = req.headers['x-api-secret'];
  if (secret !== config.server.apiSecret) {
    return res.status(401).json({ error: 'Invalid API secret' });
  }
  next();
};

// Create HTTP server
const server = http.createServer(app);

// Initialize Socket.IO
const io = new Server(server, {
  cors: config.server.cors,
  transports: ['websocket', 'polling'],
  pingTimeout: 30000,
  pingInterval: 10000
});

// State
const workerManager = new WorkerManager();
const rooms = new Map();

// ============================================
// API ROUTES
// ============================================

// Health check (public)
app.get('/health', async (req, res) => {
  try {
    const stats = await workerManager.getStats();
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      workers: stats,
      roomCount: rooms.size
    });
  } catch (error) {
    res.status(500).json({ status: 'error', error: error.message });
  }
});

// All other routes require API secret
app.use('/api', validateApiSecret);

// Get router RTP capabilities
app.get('/api/rooms/:roomId/rtp-capabilities', async (req, res) => {
  try {
    const { roomId } = req.params;
    const room = await getOrCreateRoom(roomId);
    
    res.json({
      rtpCapabilities: room.getRouterRtpCapabilities()
    });
  } catch (error) {
    console.error('Error getting RTP capabilities:', error);
    res.status(500).json({ error: error.message });
  }
});

// Join room
app.post('/api/rooms/:roomId/join', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { peerId, displayName, odtUserId, rtpCapabilities } = req.body;
    
    const room = await getOrCreateRoom(roomId);
    const peer = room.addPeer(peerId, { displayName, odtUserId });
    peer.setRtpCapabilities(rtpCapabilities);
    
    const existingProducers = room.getOtherProducers(peerId);
    
    res.json({
      joined: true,
      rtpCapabilities: room.getRouterRtpCapabilities(),
      existingProducers,
      activeSpeakerId: room.activeSpeakerId
    });
  } catch (error) {
    console.error('Error joining room:', error);
    res.status(500).json({ error: error.message });
  }
});

// Leave room
app.post('/api/rooms/:roomId/leave', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { peerId } = req.body;
    
    const room = rooms.get(roomId);
    if (!room) {
      return res.json({ left: true });
    }
    
    const remainingPeers = await room.removePeer(peerId);
    
    if (remainingPeers === 0) {
      console.log(`[Server] Room ${roomId} is empty, closing...`);
      room.close();
      rooms.delete(roomId);
    }
    
    io.to(roomId).emit('peerLeft', { peerId });
    
    res.json({ left: true, remainingPeers });
  } catch (error) {
    console.error('Error leaving room:', error);
    res.status(500).json({ error: error.message });
  }
});

// Create WebRTC transport
app.post('/api/rooms/:roomId/create-transport', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { peerId, direction } = req.body;
    
    const room = rooms.get(roomId);
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    
    const transportParams = await room.createWebRtcTransport(peerId, direction);
    
    res.json(transportParams);
  } catch (error) {
    console.error('Error creating transport:', error);
    res.status(500).json({ error: error.message });
  }
});

// Connect transport
app.post('/api/rooms/:roomId/connect-transport', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { peerId, transportId, dtlsParameters } = req.body;
    
    const room = rooms.get(roomId);
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    
    await room.connectTransport(peerId, transportId, dtlsParameters);
    
    res.json({ connected: true });
  } catch (error) {
    console.error('Error connecting transport:', error);
    res.status(500).json({ error: error.message });
  }
});

// Produce media
app.post('/api/rooms/:roomId/produce', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { peerId, transportId, kind, rtpParameters, appData } = req.body;
    
    const room = rooms.get(roomId);
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    
    const { id: producerId } = await room.createProducer(
      peerId,
      transportId,
      kind,
      rtpParameters,
      appData
    );
    
    io.to(roomId).emit('newProducer', {
      producerId,
      producerPeerId: peerId,
      kind
    });
    
    res.json({ producerId });
  } catch (error) {
    console.error('Error producing:', error);
    res.status(500).json({ error: error.message });
  }
});

// Consume media
app.post('/api/rooms/:roomId/consume', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { peerId, producerId, rtpCapabilities } = req.body;
    
    const room = rooms.get(roomId);
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    
    const consumerParams = await room.createConsumer(
      peerId,
      producerId,
      rtpCapabilities
    );
    
    res.json(consumerParams);
  } catch (error) {
    console.error('Error consuming:', error);
    res.status(500).json({ error: error.message });
  }
});

// Resume consumer
app.post('/api/rooms/:roomId/consumer-resume', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { peerId, consumerId } = req.body;
    
    const room = rooms.get(roomId);
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    
    await room.resumeConsumer(peerId, consumerId);
    
    res.json({ resumed: true });
  } catch (error) {
    console.error('Error resuming consumer:', error);
    res.status(500).json({ error: error.message });
  }
});

// Pause consumer
app.post('/api/rooms/:roomId/consumer-pause', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { peerId, consumerId } = req.body;
    
    const room = rooms.get(roomId);
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    
    await room.pauseConsumer(peerId, consumerId);
    
    res.json({ paused: true });
  } catch (error) {
    console.error('Error pausing consumer:', error);
    res.status(500).json({ error: error.message });
  }
});

// Set consumer layers
app.post('/api/rooms/:roomId/consumer-layers', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { peerId, consumerId, spatialLayer, temporalLayer } = req.body;
    
    const room = rooms.get(roomId);
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    
    await room.setConsumerLayers(peerId, consumerId, spatialLayer, temporalLayer);
    
    res.json({ updated: true });
  } catch (error) {
    console.error('Error setting consumer layers:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update visibility
app.post('/api/rooms/:roomId/update-visibility', async (req, res) => {
  try {
    const { roomId } = req.params;
    const { peerId, visibilityState } = req.body;
    
    const room = rooms.get(roomId);
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    
    room.updatePeerVisibility(peerId, visibilityState);
    
    res.json({ updated: true });
  } catch (error) {
    console.error('Error updating visibility:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get room stats
app.get('/api/rooms/:roomId/stats', async (req, res) => {
  try {
    const { roomId } = req.params;
    
    const room = rooms.get(roomId);
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    
    res.json(room.getStats());
  } catch (error) {
    console.error('Error getting room stats:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// SOCKET.IO HANDLERS
// ============================================

io.on('connection', (socket) => {
  console.log(`[Socket] Client connected: ${socket.id}`);
  
  let currentRoomId = null;
  let currentPeerId = null;
  
  socket.on('joinRoom', async ({ roomId, peerId }) => {
    console.log(`[Socket] Peer ${peerId} joining room ${roomId}`);
    
    socket.join(roomId);
    currentRoomId = roomId;
    currentPeerId = peerId;
    
    socket.to(roomId).emit('peerJoined', { peerId });
  });
  
  socket.on('visibilityUpdate', async ({ roomId, peerId, visibility }) => {
    const room = rooms.get(roomId);
    if (room) {
      room.updatePeerVisibility(peerId, visibility);
    }
  });
  
  socket.on('requestLayer', async ({ roomId, peerId, consumerId, spatialLayer, temporalLayer }) => {
    const room = rooms.get(roomId);
    if (room) {
      try {
        await room.setConsumerLayers(peerId, consumerId, spatialLayer, temporalLayer);
      } catch (error) {
        socket.emit('error', { message: error.message });
      }
    }
  });
  
  socket.on('disconnect', async () => {
    console.log(`[Socket] Client disconnected: ${socket.id}`);
    
    if (currentRoomId && currentPeerId) {
      const room = rooms.get(currentRoomId);
      if (room) {
        const remainingPeers = await room.removePeer(currentPeerId);
        
        if (remainingPeers === 0) {
          room.close();
          rooms.delete(currentRoomId);
        } else {
          io.to(currentRoomId).emit('peerLeft', { peerId: currentPeerId });
        }
      }
    }
  });
});

// ============================================
// HELPER FUNCTIONS
// ============================================

async function getOrCreateRoom(roomId) {
  if (rooms.has(roomId)) {
    return rooms.get(roomId);
  }
  
  const worker = workerManager.getLeastLoadedWorker();
  
  const router = await worker.createRouter({
    mediaCodecs: config.router.mediaCodecs
  });
  
  const room = new Room(roomId, router, worker.pid);
  
  setupRoomEvents(room);
  
  rooms.set(roomId, room);
  console.log(`[Server] Room ${roomId} created on worker ${worker.pid}`);
  
  return room;
}

function setupRoomEvents(room) {
  room.on('activeSpeakerChanged', (data) => {
    io.to(room.id).emit('activeSpeakerChanged', data);
  });
  
  room.on('bandwidthChange', (data) => {
    io.to(room.id).emit('bandwidthChange', data);
  });
  
  room.on('videoFrozen', (data) => {
    io.to(room.id).emit('videoFrozen', data);
  });
  
  room.on('videoResumed', (data) => {
    io.to(room.id).emit('videoResumed', data);
  });
  
  room.on('qualityDegraded', (data) => {
    io.to(room.id).emit('qualityDegraded', data);
  });
  
  room.on('newProducer', (data) => {
    io.to(room.id).emit('newProducer', data);
  });
  
  room.on('consumerClosed', (data) => {
    io.to(room.id).emit('consumerClosed', data);
  });
  
  room.on('peerLeft', (data) => {
    io.to(room.id).emit('peerLeft', data);
  });
  
  room.on('closed', (data) => {
    io.to(room.id).emit('roomClosed', data);
  });
}

// ============================================
// STARTUP
// ============================================

async function start() {
  try {
    await workerManager.init();
    
    const host = config.server.host;
    const port = config.server.port;
    
    server.listen(port, host, () => {
      console.log('============================================');
      console.log('  Mediasoup SFU Server Started');
      console.log('============================================');
      console.log(`  Host: ${host}`);
      console.log(`  Port: ${port}`);
      console.log(`  Workers: ${config.worker.numWorkers}`);
      console.log(`  RTC Ports: ${config.worker.rtcMinPort}-${config.worker.rtcMaxPort}`);
      console.log('============================================');
    });
    
    workerManager.on('workerDied', async ({ workerId, error }) => {
      console.error(`[Server] Worker ${workerId} died, migrating rooms...`);
      
      for (const [roomId, room] of rooms) {
        if (room.workerPid === workerId) {
          io.to(roomId).emit('roomRecreating', { roomId });
          rooms.delete(roomId);
        }
      }
    });
    
  } catch (error) {
    console.error('[Server] Failed to start:', error);
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGINT', async () => {
  console.log('\n[Server] Shutting down...');
  
  for (const room of rooms.values()) {
    room.close();
  }
  rooms.clear();
  
  await workerManager.close();
  
  server.close();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  console.log('\n[Server] Received SIGTERM, shutting down...');
  
  for (const room of rooms.values()) {
    room.close();
  }
  rooms.clear();
  
  await workerManager.close();
  
  server.close();
  process.exit(0);
});

start();