/**
 * Peer Class - Represents a participant
 */

class Peer {
  constructor(id, data = {}) {
    this.id = id;
    this.displayName = data.displayName || `User ${id}`;
    this.odtUserId = data.odtUserId || null;
    
    // Transports
    this.sendTransport = null;
    this.recvTransport = null;
    
    // Producers & Consumers
    this.producers = new Map();
    this.consumers = new Map();
    
    // Quality state
    this.currentQualityLevel = 'HIGH';
    this.isVideoFrozen = false;
    this.visibilityState = 'VISIBLE_MEDIUM';
    
    // RTP capabilities
    this.rtpCapabilities = null;
    
    // Monitoring
    this.bweInterval = null;
    this.joinedAt = Date.now();
    
    // Metadata
    this.metadata = data.metadata || {};
  }

  hasProducer(producerId) {
    return this.producers.has(producerId);
  }

  getProducerByKind(kind) {
    for (const producer of this.producers.values()) {
      if (producer.kind === kind) {
        return producer;
      }
    }
    return null;
  }

  getActiveProducers() {
    const active = [];
    for (const producer of this.producers.values()) {
      if (!producer.paused) {
        active.push(producer);
      }
    }
    return active;
  }

  isProducingAudio() {
    const audioProducer = this.getProducerByKind('audio');
    return audioProducer && !audioProducer.paused;
  }

  isProducingVideo() {
    const videoProducer = this.getProducerByKind('video');
    return videoProducer && !videoProducer.paused;
  }

  setRtpCapabilities(rtpCapabilities) {
    this.rtpCapabilities = rtpCapabilities;
  }

  setVisibility(state) {
    const validStates = [
      'ACTIVE_SPEAKER',
      'VISIBLE_LARGE',
      'VISIBLE_MEDIUM',
      'VISIBLE_SMALL',
      'OFFSCREEN'
    ];
    if (validStates.includes(state)) {
      this.visibilityState = state;
    }
  }

  toJSON() {
    return {
      id: this.id,
      displayName: this.displayName,
      odtUserId: this.odtUserId,
      producerCount: this.producers.size,
      consumerCount: this.consumers.size,
      qualityLevel: this.currentQualityLevel,
      isVideoFrozen: this.isVideoFrozen,
      isProducingAudio: this.isProducingAudio(),
      isProducingVideo: this.isProducingVideo(),
      joinedAt: this.joinedAt
    };
  }

  close() {
    if (this.bweInterval) {
      clearInterval(this.bweInterval);
      this.bweInterval = null;
    }

    for (const producer of this.producers.values()) {
      try { producer.close(); } catch (e) {}
    }
    this.producers.clear();

    for (const consumer of this.consumers.values()) {
      try { consumer.close(); } catch (e) {}
    }
    this.consumers.clear();

    try {
      if (this.sendTransport) {
        this.sendTransport.close();
        this.sendTransport = null;
      }
      if (this.recvTransport) {
        this.recvTransport.close();
        this.recvTransport = null;
      }
    } catch (e) {}
  }
}

module.exports = Peer;