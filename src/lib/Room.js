/**
 * Room Manager - Handles Router, AudioLevelObserver, BWE
 */

const config = require('../config/mediasoup.config');
const Peer = require('./Peer');
const EventEmitter = require('events');

class Room extends EventEmitter {
  constructor(roomId, router, workerPid) {
    super();
    
    this.id = roomId;
    this.router = router;
    this.workerPid = workerPid;
    this.peers = new Map();
    this.audioLevelObserver = null;
    this.activeSpeakerId = null;
    this.createdAt = Date.now();
    
    this._setupAudioLevelObserver();
  }

  async _setupAudioLevelObserver() {
    try {
      this.audioLevelObserver = await this.router.createAudioLevelObserver({
        maxEntries: config.activeSpeaker.maxEntries,
        threshold: config.activeSpeaker.threshold,
        interval: config.activeSpeaker.interval
      });

      this.audioLevelObserver.on('volumes', (volumes) => {
        if (volumes.length > 0) {
          const { producer, volume } = volumes[0];
          const peer = this._findPeerByProducerId(producer.id);
          
          if (peer && peer.id !== this.activeSpeakerId) {
            const previousSpeaker = this.activeSpeakerId;
            this.activeSpeakerId = peer.id;
            
            console.log(`[Room ${this.id}] Active speaker: ${peer.id}`);
            
            this.emit('activeSpeakerChanged', {
              roomId: this.id,
              odtPeerId: peer.id,
              previousSpeakerId: previousSpeaker,
              volume
            });
            
            this._updateConsumerLayers();
          }
        }
      });

      this.audioLevelObserver.on('silence', () => {
        this.activeSpeakerId = null;
        this.emit('silence', { roomId: this.id });
      });

      console.log(`[Room ${this.id}] AudioLevelObserver created`);
    } catch (error) {
      console.error(`[Room ${this.id}] Failed to create AudioLevelObserver:`, error);
    }
  }

  _findPeerByProducerId(producerId) {
    for (const peer of this.peers.values()) {
      if (peer.hasProducer(producerId)) {
        return peer;
      }
    }
    return null;
  }

  async _updateConsumerLayers() {
    const activeSpeakerId = this.activeSpeakerId;
    
    for (const peer of this.peers.values()) {
      for (const consumer of peer.consumers.values()) {
        if (consumer.kind !== 'video') continue;
        
        try {
          const producerPeer = this._findPeerByProducerId(consumer.producerId);
          
          if (producerPeer && producerPeer.id === activeSpeakerId) {
            await consumer.setPreferredLayers({
              spatialLayer: config.consumer.layerSelection.ACTIVE_SPEAKER.spatial,
              temporalLayer: config.consumer.layerSelection.ACTIVE_SPEAKER.temporal
            });
          } else if (peer.visibilityState === 'VISIBLE_LARGE') {
            await consumer.setPreferredLayers({
              spatialLayer: config.consumer.layerSelection.VISIBLE_LARGE.spatial,
              temporalLayer: config.consumer.layerSelection.VISIBLE_LARGE.temporal
            });
          } else if (peer.visibilityState === 'VISIBLE_MEDIUM') {
            await consumer.setPreferredLayers({
              spatialLayer: config.consumer.layerSelection.VISIBLE_MEDIUM.spatial,
              temporalLayer: config.consumer.layerSelection.VISIBLE_MEDIUM.temporal
            });
          } else if (peer.visibilityState === 'VISIBLE_SMALL') {
            await consumer.setPreferredLayers({
              spatialLayer: config.consumer.layerSelection.VISIBLE_SMALL.spatial,
              temporalLayer: config.consumer.layerSelection.VISIBLE_SMALL.temporal
            });
          }
        } catch (error) {
          // Consumer might be closed
        }
      }
    }
  }

  getRouterRtpCapabilities() {
    return this.router.rtpCapabilities;
  }

  async createWebRtcTransport(peerId, direction) {
    const peer = this.peers.get(peerId);
    if (!peer) {
      throw new Error(`Peer ${peerId} not found in room ${this.id}`);
    }

    const transport = await this.router.createWebRtcTransport({
      ...config.webRtcTransport,
      appData: { peerId, direction }
    });

    if (direction === 'send') {
      transport.on('dtlsstatechange', (dtlsState) => {
        console.log(`[Room ${this.id}] Transport DTLS state: ${dtlsState}`);
      });

      this._setupBweMonitoring(transport, peer);
    }

    if (direction === 'send') {
      peer.sendTransport = transport;
    } else {
      peer.recvTransport = transport;
    }

    return {
      id: transport.id,
      iceParameters: transport.iceParameters,
      iceCandidates: transport.iceCandidates,
      dtlsParameters: transport.dtlsParameters,
      sctpParameters: transport.sctpParameters
    };
  }

  _setupBweMonitoring(transport, peer) {
    const bweInterval = setInterval(async () => {
      if (transport.closed) {
        clearInterval(bweInterval);
        return;
      }

      try {
        const stats = await transport.getStats();
        
        for (const [key, value] of stats) {
          if (value.type === 'transport') {
            const availableOutgoingBitrate = value.availableOutgoingBitrate;
            
            if (availableOutgoingBitrate !== undefined) {
              const bandwidthKbps = availableOutgoingBitrate / 1000;
              const qualityLevel = this._getBandwidthLevel(bandwidthKbps);
              
              if (peer.currentQualityLevel !== qualityLevel) {
                console.log(`[Room ${this.id}] Peer ${peer.id} bandwidth: ${bandwidthKbps.toFixed(0)} kbps -> ${qualityLevel}`);
                
                peer.currentQualityLevel = qualityLevel;
                
                this.emit('bandwidthChange', {
                  roomId: this.id,
                  odtPeerId: peer.id,
                  bandwidthKbps,
                  qualityLevel
                });

                this._applyAudioFirstPolicy(peer, qualityLevel, bandwidthKbps);
              }
            }
          }
        }
      } catch (error) {
        if (!transport.closed) {
          console.warn(`[Room ${this.id}] BWE monitoring error`);
        }
      }
    }, 1000);

    peer.bweInterval = bweInterval;
  }

  _getBandwidthLevel(bandwidthKbps) {
    const levels = config.bandwidth.levels;
    
    if (bandwidthKbps >= levels.HIGH.minBandwidth) return 'HIGH';
    if (bandwidthKbps >= levels.MEDIUM.minBandwidth) return 'MEDIUM';
    if (bandwidthKbps >= levels.LOW.minBandwidth) return 'LOW';
    if (bandwidthKbps >= levels.MINIMUM.minBandwidth) return 'MINIMUM';
    return 'AUDIO_ONLY';
  }

  async _applyAudioFirstPolicy(peer, qualityLevel, bandwidthKbps) {
    const audioFirst = config.audioFirst;
    
    if (qualityLevel === 'AUDIO_ONLY' || bandwidthKbps < audioFirst.criticalBandwidth) {
      console.log(`[Room ${this.id}] Peer ${peer.id} entering audio-only mode`);
      
      for (const producer of peer.producers.values()) {
        if (producer.kind === 'video' && !producer.paused) {
          await producer.pause();
          this.emit('videoFrozen', {
            roomId: this.id,
            odtPeerId: peer.id,
            reason: 'LOW_BANDWIDTH'
          });
        }
      }
      
      peer.isVideoFrozen = true;
      return;
    }

    if (bandwidthKbps < audioFirst.warningBandwidth) {
      const degradationIndex = Math.min(
        Math.floor((audioFirst.warningBandwidth - bandwidthKbps) / 20),
        audioFirst.degradationSteps.length - 2
      );
      
      const degradation = audioFirst.degradationSteps[degradationIndex];
      
      this.emit('qualityDegraded', {
        roomId: this.id,
        odtPeerId: peer.id,
        degradation,
        bandwidthKbps
      });
    }

    if (peer.isVideoFrozen && qualityLevel !== 'AUDIO_ONLY' && bandwidthKbps >= audioFirst.warningBandwidth) {
      console.log(`[Room ${this.id}] Peer ${peer.id} resuming video`);
      
      for (const producer of peer.producers.values()) {
        if (producer.kind === 'video' && producer.paused) {
          await producer.resume();
        }
      }
      
      peer.isVideoFrozen = false;
      
      this.emit('videoResumed', {
        roomId: this.id,
        odtPeerId: peer.id
      });
    }
  }

  async connectTransport(peerId, transportId, dtlsParameters) {
    const peer = this.peers.get(peerId);
    if (!peer) throw new Error('Peer not found');

    const transport = peer.sendTransport?.id === transportId 
      ? peer.sendTransport 
      : peer.recvTransport;
    
    if (!transport) throw new Error('Transport not found');

    await transport.connect({ dtlsParameters });
    console.log(`[Room ${this.id}] Transport ${transportId} connected`);
  }

  async createProducer(peerId, transportId, kind, rtpParameters, appData = {}) {
    const peer = this.peers.get(peerId);
    if (!peer || !peer.sendTransport) {
      throw new Error('Peer or send transport not found');
    }

    const producer = await peer.sendTransport.produce({
      kind,
      rtpParameters,
      appData: { ...appData, peerId }
    });

    peer.producers.set(producer.id, producer);

    if (kind === 'audio' && this.audioLevelObserver) {
      try {
        await this.audioLevelObserver.addProducer({ producerId: producer.id });
      } catch (error) {
        console.warn(`[Room ${this.id}] Failed to add producer to AudioLevelObserver`);
      }
    }

    producer.on('transportclose', () => {
      peer.producers.delete(producer.id);
    });

    this.emit('newProducer', {
      roomId: this.id,
      producerPeerId: peerId,
      producerId: producer.id,
      kind: producer.kind
    });

    console.log(`[Room ${this.id}] Producer created: ${producer.id} (${kind})`);
    
    return { id: producer.id };
  }

  async createConsumer(consumerPeerId, producerId, rtpCapabilities) {
    const consumerPeer = this.peers.get(consumerPeerId);
    if (!consumerPeer || !consumerPeer.recvTransport) {
      throw new Error('Consumer peer or recv transport not found');
    }

    if (!this.router.canConsume({ producerId, rtpCapabilities })) {
      throw new Error('Cannot consume this producer');
    }

    let producer = null;
    let producerPeerId = null;
    
    for (const [peerId, peer] of this.peers) {
      if (peer.producers.has(producerId)) {
        producer = peer.producers.get(producerId);
        producerPeerId = peerId;
        break;
      }
    }

    if (!producer) {
      throw new Error('Producer not found');
    }

    const consumer = await consumerPeer.recvTransport.consume({
      producerId,
      rtpCapabilities,
      paused: true,
      appData: { producerPeerId, consumerPeerId }
    });

    consumerPeer.consumers.set(consumer.id, consumer);

    if (consumer.kind === 'video') {
      try {
        await consumer.setPreferredLayers({
          spatialLayer: config.consumer.defaultSpatialLayer,
          temporalLayer: config.consumer.defaultTemporalLayer
        });
      } catch (error) {
        // Might not be simulcast
      }
    }

    consumer.on('transportclose', () => {
      consumerPeer.consumers.delete(consumer.id);
    });

    consumer.on('producerclose', () => {
      consumerPeer.consumers.delete(consumer.id);
      this.emit('consumerClosed', {
        roomId: this.id,
        consumerId: consumer.id,
        consumerPeerId
      });
    });

    consumer.on('producerpause', () => {
      this.emit('consumerPaused', {
        roomId: this.id,
        consumerId: consumer.id,
        consumerPeerId
      });
    });

    consumer.on('producerresume', () => {
      this.emit('consumerResumed', {
        roomId: this.id,
        consumerId: consumer.id,
        consumerPeerId
      });
    });

    console.log(`[Room ${this.id}] Consumer created: ${consumer.id}`);

    return {
      id: consumer.id,
      producerId,
      kind: consumer.kind,
      rtpParameters: consumer.rtpParameters,
      producerPeerId,
      appData: consumer.appData
    };
  }

  async resumeConsumer(peerId, consumerId) {
    const peer = this.peers.get(peerId);
    if (!peer) throw new Error('Peer not found');

    const consumer = peer.consumers.get(consumerId);
    if (!consumer) throw new Error('Consumer not found');

    await consumer.resume();
  }

  async pauseConsumer(peerId, consumerId) {
    const peer = this.peers.get(peerId);
    if (!peer) throw new Error('Peer not found');

    const consumer = peer.consumers.get(consumerId);
    if (!consumer) throw new Error('Consumer not found');

    await consumer.pause();
  }

  async setConsumerLayers(peerId, consumerId, spatialLayer, temporalLayer) {
    const peer = this.peers.get(peerId);
    if (!peer) throw new Error('Peer not found');

    const consumer = peer.consumers.get(consumerId);
    if (!consumer || consumer.kind !== 'video') {
      throw new Error('Video consumer not found');
    }

    await consumer.setPreferredLayers({ spatialLayer, temporalLayer });
  }

  updatePeerVisibility(peerId, visibilityState) {
    const peer = this.peers.get(peerId);
    if (!peer) return;

    peer.visibilityState = visibilityState;
    this._updateConsumerLayers();
  }

  addPeer(peerId, peerData = {}) {
    if (this.peers.has(peerId)) {
      return this.peers.get(peerId);
    }

    const peer = new Peer(peerId, peerData);
    this.peers.set(peerId, peer);
    
    console.log(`[Room ${this.id}] Peer ${peerId} added (total: ${this.peers.size})`);
    
    return peer;
  }

  async removePeer(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer) return;

    if (peer.bweInterval) {
      clearInterval(peer.bweInterval);
    }

    for (const producer of peer.producers.values()) {
      try { producer.close(); } catch (e) {}
    }

    for (const consumer of peer.consumers.values()) {
      try { consumer.close(); } catch (e) {}
    }

    try {
      if (peer.sendTransport) peer.sendTransport.close();
      if (peer.recvTransport) peer.recvTransport.close();
    } catch (e) {}

    this.peers.delete(peerId);

    if (this.activeSpeakerId === peerId) {
      this.activeSpeakerId = null;
    }

    console.log(`[Room ${this.id}] Peer ${peerId} removed (remaining: ${this.peers.size})`);

    this.emit('peerLeft', { roomId: this.id, peerId });

    return this.peers.size;
  }

  getOtherProducers(excludePeerId) {
    const producers = [];
    
    for (const [peerId, peer] of this.peers) {
      if (peerId === excludePeerId) continue;
      
      for (const [producerId, producer] of peer.producers) {
        producers.push({
          producerId,
          producerPeerId: peerId,
          kind: producer.kind,
          paused: producer.paused
        });
      }
    }
    
    return producers;
  }

  getStats() {
    const peerStats = [];
    
    for (const [peerId, peer] of this.peers) {
      peerStats.push({
        peerId,
        producerCount: peer.producers.size,
        consumerCount: peer.consumers.size,
        qualityLevel: peer.currentQualityLevel,
        isVideoFrozen: peer.isVideoFrozen,
        visibilityState: peer.visibilityState
      });
    }
    
    return {
      roomId: this.id,
      workerPid: this.workerPid,
      peerCount: this.peers.size,
      activeSpeakerId: this.activeSpeakerId,
      peers: peerStats,
      createdAt: this.createdAt,
      uptime: Date.now() - this.createdAt
    };
  }

  close() {
    console.log(`[Room ${this.id}] Closing room...`);
    
    for (const peerId of this.peers.keys()) {
      this.removePeer(peerId);
    }
    
    if (this.audioLevelObserver) {
      this.audioLevelObserver.close();
    }
    
    this.router.close();
    
    this.emit('closed', { roomId: this.id });
  }
}

module.exports = Room;