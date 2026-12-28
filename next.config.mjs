/** @type {import('next').NextConfig} */
const extraOrigins = (process.env.ALLOWED_DEV_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const nextConfig = {
  reactStrictMode: true,
  experimental: {
    // undici is a native Node module (bundled with Node's fetch); nodemailer
    // opens raw TCP/TLS sockets. Keep both external so Next.js does not try to
    // bundle their Node-specific internals.
    serverComponentsExternalPackages: ['undici', 'nodemailer'],
  },
  allowedDevOrigins: [
    'localhost',
    '127.0.0.1',
    '192.168.1.12',
    '192.168.*.*',
    '10.*.*.*',
    'qsbmns33-3000.asse.devtunnels.ms',
    ...extraOrigins,
  ],
};

export default nextConfig;
