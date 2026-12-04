const https = require('https');

process.loadEnvFile(require('node:path').join(__dirname, 'jarvis', '.env.local'));
const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID;
const CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET;
const REFRESH_TOKEN = process.env.SPOTIFY_REFRESH_TOKEN;

function testTokenRefresh() {
  return new Promise((resolve, reject) => {
    const authString = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');

    const postData = `grant_type=refresh_token&refresh_token=${encodeURIComponent(REFRESH_TOKEN)}`;

    console.log('Testing token refresh...');

    const options = {
      hostname: 'accounts.spotify.com',
      path: '/api/token',
      method: 'POST',
      headers: {
        'Authorization': `Basic ${authString}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(postData)
      }
    };

    const req = https.request(options, (res) => {
      let data = '';

      console.log('Status:', res.statusCode);

      res.on('data', (chunk) => {
        data += chunk;
      });

      res.on('end', () => {
        try {
          const response = JSON.parse(data);
          if (response.access_token) {
            console.log('Spotify token refresh succeeded.');
            console.log('Expires in:', response.expires_in, 'seconds');
            resolve(response);
          } else {
            console.log('\n❌ FAILED:', response.error);
            console.log('Description:', response.error_description);
            reject(new Error(response.error_description || response.error));
          }
        } catch (e) {
          console.log('Invalid JSON response');
          reject(e);
        }
      });
    });

    req.on('error', (err) => {
      console.error('Request error:', err);
      reject(err);
    });

    req.write(postData);
    req.end();
  });
}

testTokenRefresh()
  .then(() => process.exit(0))
  .catch(() => process.exit(1));
