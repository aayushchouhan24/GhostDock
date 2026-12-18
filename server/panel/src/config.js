export const config = {
  port: Number(process.env.PANEL_PORT || 8080),
  host: process.env.PANEL_HOST,
  origin: process.env.PANEL_ORIGIN || `https://${process.env.PANEL_HOST}`,
  cdpPort: Number(process.env.CDP_PORT || 9222),
  display: process.env.DISPLAY || ':99',
  mongoUrl: process.env.MONGO_URL,
  secretKey: process.env.SECRET_KEY,
  githubClientId: process.env.GITHUB_CLIENT_ID,
  githubClientSecret: process.env.GITHUB_CLIENT_SECRET,
  // Keys of an AWS user that may only call Bedrock models; given to the admin's apps
  bedrock: process.env.BEDROCK_ACCESS_KEY_ID && process.env.BEDROCK_SECRET_ACCESS_KEY
    ? { accessKeyId: process.env.BEDROCK_ACCESS_KEY_ID, secretAccessKey: process.env.BEDROCK_SECRET_ACCESS_KEY, region: process.env.BEDROCK_REGION || 'us-east-1' }
    : null,
  appsDir: process.env.APPS_DIR || '/opt/deadshot/apps',
  uploadsDir: process.env.UPLOADS_DIR || '/opt/deadshot/uploads',
  dataDir: process.env.DATA_DIR || '/var/lib/deadshot',
  firstAppPort: 4100,
  maxUploadBytes: 500 * 1024 * 1024,
  defaultViewport: { width: 1366, height: 768 },
};

if (!config.host || !config.mongoUrl || !config.secretKey) {
  throw new Error('PANEL_HOST, MONGO_URL and SECRET_KEY must be set');
}
