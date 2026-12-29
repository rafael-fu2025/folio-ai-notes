/** @type {import('next').NextConfig} */
const extraOrigins = (process.env.ALLOWED_DEV_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // undici is a native Node module; nodemailer opens raw TCP/TLS sockets.
  // Keep both external so Next.js does not bundle their Node-specific internals.
  serverExternalPackages: ['undici', 'nodemailer'],
  allowedDevOrigins: ['localhost', '127.0.0.1', ...extraOrigins],
};

export default nextConfig;
