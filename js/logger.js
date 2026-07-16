const LOG_LEVELS = {
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3,
};

class Logger {
  constructor(context = 'App') {
    this.context = context;
    this.level = LOG_LEVELS.DEBUG;
    this.logs = [];
    this.subscribers = [];
  }

  setLevel(level) {
    this.level = LOG_LEVELS[level] || LOG_LEVELS.DEBUG;
  }

  subscribe(callback) {
    this.subscribers.push(callback);
  }

  notify(entry) {
    this.subscribers.forEach(cb => cb(entry));
  }

  debug(message, data = null) {
    this.log('DEBUG', message, data);
  }

  info(message, data = null) {
    this.log('INFO', message, data);
  }

  warn(message, data = null) {
    this.log('WARN', message, data);
  }

  error(message, data = null) {
    this.log('ERROR', message, data);
  }

  log(level, message, data) {
    if (LOG_LEVELS[level] < this.level) return;

    const entry = {
      timestamp: new Date().toISOString(),
      level,
      context: this.context,
      message,
      data,
    };

    this.logs.push(entry);
    this.notify(entry);

    const style = {
      DEBUG: 'color: #888',
      INFO: 'color: #44ff44',
      WARN: 'color: #ffaa00',
      ERROR: 'color: #ff4444',
    }[level];

    console.log(`%c[${level}] ${this.context}: ${message}`, style, data || '');
  }

  getLogs(level = null) {
    if (level) {
      return this.logs.filter(l => l.level === level);
    }
    return this.logs;
  }

  clear() {
    this.logs = [];
  }
}

export const logger = new Logger('ZAP-LABS');
export { Logger, LOG_LEVELS };
