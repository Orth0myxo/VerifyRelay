import type { FastifyInstance } from 'fastify';
import { createApp } from '../../app.js';
import type { ReadinessProbe } from './readiness.js';

export interface WorkerHealthAppOptions {
  serviceName: string;
  serviceVersion: string;
  probes: ReadinessProbe[];
}

export function createWorkerHealthApp(options: WorkerHealthAppOptions): FastifyInstance {
  return createApp({
    serviceName: options.serviceName,
    serviceVersion: options.serviceVersion,
    readinessProbes: options.probes,
    metricsEnabled: false,
  });
}
