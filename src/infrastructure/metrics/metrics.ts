export type MetricLabels = Record<string, string | number>;

interface HistogramState {
  count: number;
  sum: number;
  buckets: number[];
}

const DEFAULT_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

function labelKey(labels: MetricLabels): string {
  return Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}="${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
    .join(',');
}

function seriesName(name: string, labels: MetricLabels): string {
  const rendered = labelKey(labels);
  return rendered ? `${name}{${rendered}}` : name;
}

export class MetricsRegistry {
  private readonly counters = new Map<string, number>();
  private readonly histograms = new Map<string, HistogramState>();
  private readonly buckets: number[];

  constructor(buckets: readonly number[] = DEFAULT_BUCKETS) {
    this.buckets = [...buckets].sort((a, b) => a - b);
  }

  increment(name: string, labels: MetricLabels = {}, value = 1): void {
    const key = seriesName(name, labels);
    this.counters.set(key, (this.counters.get(key) ?? 0) + value);
  }

  observe(name: string, value: number, labels: MetricLabels = {}): void {
    const key = seriesName(name, labels);
    let state = this.histograms.get(key);
    if (!state) {
      state = { count: 0, sum: 0, buckets: this.buckets.map(() => 0) };
      this.histograms.set(key, state);
    }
    state.count += 1;
    state.sum += value;
    for (let index = 0; index < this.buckets.length; index += 1) {
      if (value <= this.buckets[index]!) {
        state.buckets[index] = (state.buckets[index] ?? 0) + 1;
      }
    }
  }

  render(): string {
    const lines: string[] = [];

    const counterNames = new Set([...this.counters.keys()].map((key) => key.split('{')[0]!));
    for (const name of counterNames) {
      lines.push(`# TYPE ${name} counter`);
      for (const [key, value] of this.counters) {
        if (key === name || key.startsWith(`${name}{`)) {
          lines.push(`${key} ${value}`);
        }
      }
    }

    const histogramNames = new Set([...this.histograms.keys()].map((key) => key.split('{')[0]!));
    for (const name of histogramNames) {
      lines.push(`# TYPE ${name} histogram`);
      for (const [key, state] of this.histograms) {
        if (key !== name && !key.startsWith(`${name}{`)) {
          continue;
        }
        const labelPart = key.includes('{') ? key.slice(key.indexOf('{') + 1, -1) : '';
        const labels = (extra?: string) => {
          const parts = [labelPart, extra].filter((part) => part !== undefined && part !== '');
          return parts.length > 0 ? `{${parts.join(',')}}` : '';
        };

        for (let index = 0; index < this.buckets.length; index += 1) {
          lines.push(
            `${name}_bucket${labels(`le="${this.buckets[index]}"`)} ${state.buckets[index]}`,
          );
        }
        lines.push(`${name}_bucket${labels('le="+Inf"')} ${state.count}`);
        lines.push(`${name}_count${labels()} ${state.count}`);
        lines.push(`${name}_sum${labels()} ${state.sum}`);
      }
    }

    return `${lines.join('\n')}\n`;
  }
}

export const defaultMetrics = new MetricsRegistry();
