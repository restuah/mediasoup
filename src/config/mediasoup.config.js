/**
 * Mediasoup Configuration for IMSMeet
 * Apache + PM2 Deployment
 */

const os = require('os');

// Detect number of CPU cores (max 4 workers)
const numWorkers = Math.min(os.cpus().length, 4);

module.exports = {
  // ============================================
  // WORKER SETTINGS
  // ============================================
  worker: {
    rtcMinPort: parseInt(process.env.MEDIASOUP_MIN_PORT) || 40000,
    rtcMaxPort: parseInt(process.env.MEDIASOUP_MAX_PORT) || 49999,
    logLevel: 'warn',
    logTags: ['info', 'ice', 'dtls', 'rtp', 'srtp', 'rtcp', 'bwe'],
    numWorkers
  },

  // ============================================
  // ROUTER SETTINGS (Per Meeting Room)
  // ============================================
  router: {
    mediaCodecs: [
      // AUDIO: Opus - optimized for voice
      {
        kind: 'audio',
        mimeType: 'audio/opus',
        clockRate: 48000,
        channels: 2,
        parameters: {
          'sprop-stereo': 0,
          'useinbandfec': 1,
          'usedtx': 1,
          'maxplaybackrate': 32000,
          'maxaveragebitrate': 32000
        }
      },
      // VIDEO: VP8 - primary with Simulcast
      {
        kind: 'video',
        mimeType: 'video/VP8',
        clockRate: 90000,
        parameters: {
          'x-google-start-bitrate': 1000
        }
      },
      // VIDEO: VP9 - fallback
      {
        kind: 'video',
        mimeType: 'video/VP9',
        clockRate: 90000,
        parameters: {
          'profile-id': 2,
          'x-google-start-bitrate': 1000
        }
      },
      // VIDEO: H264 - Safari/iOS fallback
      {
        kind: 'video',
        mimeType: 'video/H264',
        clockRate: 90000,
        parameters: {
          'packetization-mode': 1,
          'profile-level-id': '42e01f',
          'level-asymmetry-allowed': 1,
          'x-google-start-bitrate': 1000
        }
      }
    ]
  },

  // ============================================
  // WEBRTC TRANSPORT SETTINGS
  // ============================================
  webRtcTransport: {
    listenIps: [
      {
        ip: process.env.MEDIASOUP_LISTEN_IP || '0.0.0.0',
        announcedIp: process.env.MEDIASOUP_ANNOUNCED_IP || null
      }
    ],
    initialAvailableOutgoingBitrate: 1000000,
    minimumAvailableOutgoingBitrate: 150000,
    maxSctpMessageSize: 262144,
    enableTcp: true,
    enableUdp: true,
    preferUdp: true,
    iceConsentTimeout: 30
  },

  // ============================================
  // SIMULCAST CONFIGURATION (VP8 - 3 Layers)
  // ============================================
  simulcast: {
    encodings: [
      // Layer 0: LOW - thumbnails
      {
        rid: 'r0',
        maxBitrate: 150000,
        maxFramerate: 15,
        scaleResolutionDownBy: 4
      },
      // Layer 1: MEDIUM - grid view
      {
        rid: 'r1',
        maxBitrate: 500000,
        maxFramerate: 20,
        scaleResolutionDownBy: 2
      },
      // Layer 2: HIGH - active speaker
      {
        rid: 'r2',
        maxBitrate: 1500000,
        maxFramerate: 30,
        scaleResolutionDownBy: 1
      }
    ],
    codecOptions: {
      videoGoogleStartBitrate: 1000
    }
  },

  // ============================================
  // BANDWIDTH ESTIMATION THRESHOLDS
  // ============================================
  bandwidth: {
    levels: {
      HIGH: {
        minBandwidth: 1500,
        resolution: { width: 1280, height: 720 },
        frameRate: 30,
        spatialLayer: 2,
        temporalLayer: 2
      },
      MEDIUM: {
        minBandwidth: 800,
        resolution: { width: 640, height: 480 },
        frameRate: 20,
        spatialLayer: 1,
        temporalLayer: 1
      },
      LOW: {
        minBandwidth: 300,
        resolution: { width: 480, height: 360 },
        frameRate: 15,
        spatialLayer: 0,
        temporalLayer: 1
      },
      MINIMUM: {
        minBandwidth: 150,
        resolution: { width: 320, height: 180 },
        frameRate: 10,
        spatialLayer: 0,
        temporalLayer: 0
      },
      AUDIO_ONLY: {
        minBandwidth: 0,
        resolution: null,
        frameRate: 0,
        spatialLayer: -1,
        temporalLayer: -1
      }
    },
    switchUpThreshold: 1.2,
    switchDownThreshold: 0.9,
    minSwitchInterval: 2000,
    smoothingWindow: 5
  },

  // ============================================
  // AUDIO-FIRST POLICY
  // ============================================
  audioFirst: {
    minAudioBitrate: 16000,
    maxAudioBitrate: 64000,
    degradationSteps: [
      { action: 'REDUCE_FPS', targetFps: 15, message: 'Reducing video framerate...' },
      { action: 'REDUCE_FPS', targetFps: 10, message: 'Video framerate reduced to 10fps' },
      { action: 'REDUCE_FPS', targetFps: 5, message: 'Video framerate at minimum' },
      { action: 'REDUCE_RESOLUTION', targetLayer: 0, message: 'Switching to low resolution' },
      { action: 'FREEZE_VIDEO', fps: 1, message: 'Video paused to maintain audio' },
      { action: 'PAUSE_VIDEO', message: 'Video disabled - audio only mode' }
    ],
    criticalBandwidth: 100,
    warningBandwidth: 200
  },

  // ============================================
  // ACTIVE SPEAKER DETECTION
  // ============================================
  activeSpeaker: {
    maxEntries: 1,
    threshold: -50,
    interval: 300
  },

  // ============================================
  // CONSUMER OPTIMIZATION
  // ============================================
  consumer: {
    defaultSpatialLayer: 1,
    defaultTemporalLayer: 1,
    layerSelection: {
      ACTIVE_SPEAKER: { spatial: 2, temporal: 2 },
      VISIBLE_LARGE: { spatial: 2, temporal: 2 },
      VISIBLE_MEDIUM: { spatial: 1, temporal: 1 },
      VISIBLE_SMALL: { spatial: 0, temporal: 1 },
      OFFSCREEN: { paused: true }
    },
    pauseDelay: 500
  },

  // ============================================
  // SERVER SETTINGS
  // ============================================
  server: {
    port: parseInt(process.env.MEDIASOUP_PORT) || 3000,
    host: process.env.MEDIASOUP_HOST || '127.0.0.1',
    
    // Laravel integration
    laravelUrl: process.env.LARAVEL_URL || 'http://localhost',
    apiSecret: process.env.MEDIASOUP_API_SECRET || 'change-this-secret',
    
    // CORS - sesuaikan dengan domain Anda
    cors: {
      origin: process.env.CORS_ORIGINS ? 
        process.env.CORS_ORIGINS.split(',') : 
        ['http://localhost', 'http://127.0.0.1'],
      credentials: true
    }
  }
};