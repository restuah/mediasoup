/**
 * Worker Manager - Load balancing across CPU cores
 */

const mediasoup = require('mediasoup');
const config = require('../config/mediasoup.config');
const EventEmitter = require('events');

class WorkerManager extends EventEmitter {
  constructor() {
    super();
    this.workers = [];
    this.nextWorkerIndex = 0;
    this.workerLoads = new Map();
  }

  async init() {
    console.log(`[WorkerManager] Creating ${config.worker.numWorkers} workers...`);

    for (let i = 0; i < config.worker.numWorkers; i++) {
      const worker = await this.createWorker(i);
      this.workers.push(worker);
      this.workerLoads.set(worker.pid, 0);
    }

    console.log(`[WorkerManager] ${this.workers.length} workers created`);
    return this.workers;
  }

  async createWorker(index) {
    const worker = await mediasoup.createWorker({
      logLevel: config.worker.logLevel,
      logTags: config.worker.logTags,
      rtcMinPort: config.worker.rtcMinPort,
      rtcMaxPort: config.worker.rtcMaxPort
    });

    console.log(`[WorkerManager] Worker ${index} created [pid: ${worker.pid}]`);

    worker.on('died', (error) => {
      console.error(`[WorkerManager] Worker ${worker.pid} died:`, error);
      this.emit('workerDied', { workerId: worker.pid, error });
      this.replaceWorker(index);
    });

    worker.observer.on('newrouter', (router) => {
      this.incrementLoad(worker.pid);
    });

    return worker;
  }

  async replaceWorker(index) {
    console.log(`[WorkerManager] Replacing worker at index ${index}`);
    
    try {
      const newWorker = await this.createWorker(index);
      
      if (this.workers[index]) {
        this.workerLoads.delete(this.workers[index].pid);
      }
      
      this.workers[index] = newWorker;
      this.workerLoads.set(newWorker.pid, 0);
      
      this.emit('workerReplaced', { index, newWorkerId: newWorker.pid });
    } catch (error) {
      console.error(`[WorkerManager] Failed to replace worker:`, error);
    }
  }

  getLeastLoadedWorker() {
    if (this.workers.length === 0) {
      throw new Error('No workers available');
    }

    let minLoad = Infinity;
    let selectedWorker = this.workers[0];

    for (const worker of this.workers) {
      const load = this.workerLoads.get(worker.pid) || 0;
      if (load < minLoad) {
        minLoad = load;
        selectedWorker = worker;
      }
    }

    return selectedWorker;
  }

  getNextWorker() {
    if (this.workers.length === 0) {
      throw new Error('No workers available');
    }

    const worker = this.workers[this.nextWorkerIndex];
    this.nextWorkerIndex = (this.nextWorkerIndex + 1) % this.workers.length;
    
    return worker;
  }

  incrementLoad(workerId) {
    const current = this.workerLoads.get(workerId) || 0;
    this.workerLoads.set(workerId, current + 1);
  }

  decrementLoad(workerId) {
    const current = this.workerLoads.get(workerId) || 0;
    this.workerLoads.set(workerId, Math.max(0, current - 1));
  }

  async getStats() {
    const stats = [];

    for (const worker of this.workers) {
      try {
        const usage = await worker.getResourceUsage();
        stats.push({
          pid: worker.pid,
          load: this.workerLoads.get(worker.pid) || 0,
          resourceUsage: {
            ruUtime: usage.ru_utime,
            ruStime: usage.ru_stime,
            ruMaxrss: usage.ru_maxrss
          }
        });
      } catch (error) {
        console.error(`[WorkerManager] Failed to get stats for worker ${worker.pid}`);
      }
    }

    return stats;
  }

  async close() {
    console.log('[WorkerManager] Closing all workers...');
    
    for (const worker of this.workers) {
      try {
        worker.close();
      } catch (error) {
        console.error(`[WorkerManager] Error closing worker ${worker.pid}`);
      }
    }
    
    this.workers = [];
    this.workerLoads.clear();
  }
}

module.exports = WorkerManager;