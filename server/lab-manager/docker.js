// Dockerode client, platform-aware. On Windows/Docker Desktop the Engine API is
// a named pipe; on Linux/macOS it's a unix socket. DOCKER_HOST overrides both.
const Docker = require('dockerode');

function makeDocker() {
  if (process.env.DOCKER_HOST) return new Docker(); // dockerode parses DOCKER_HOST
  if (process.platform === 'win32') return new Docker({ socketPath: '//./pipe/docker_engine' });
  return new Docker({ socketPath: '/var/run/docker.sock' });
}

const docker = makeDocker();

async function pingDocker() {
  try {
    await docker.ping();
    return true;
  } catch {
    return false;
  }
}

module.exports = { docker, pingDocker };
