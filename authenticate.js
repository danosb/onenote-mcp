import * as msal from '@azure/msal-node';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const tokenFilePath = path.join(__dirname, '.access-token.txt');
const msalCacheFilePath = path.join(__dirname, '.msal-cache.json');

const CLIENT_ID = '14d82eec-204b-4c2f-b7e8-296a70dab67e';
const AUTHORITY = 'https://login.microsoftonline.com/consumers';
const SCOPES = ['Notes.Read', 'Notes.ReadWrite', 'User.Read'];

const msalConfig = {
  auth: {
    clientId: CLIENT_ID,
    authority: AUTHORITY,
  },
};

const msalApp = new msal.PublicClientApplication(msalConfig);

async function authenticate() {
  try {
    if (fs.existsSync(msalCacheFilePath)) {
      const cacheData = fs.readFileSync(msalCacheFilePath, 'utf8');
      msalApp.getTokenCache().deserialize(cacheData);
    }

    const accounts = await msalApp.getTokenCache().getAllAccounts();
    if (accounts.length > 0) {
      try {
        const result = await msalApp.acquireTokenSilent({
          account: accounts[0],
          scopes: SCOPES,
        });
        console.log('Token acquired silently (refreshed from cache).');
        fs.writeFileSync(tokenFilePath, JSON.stringify({ token: result.accessToken }));
        const cacheData = msalApp.getTokenCache().serialize();
        fs.writeFileSync(msalCacheFilePath, cacheData);
        console.log('Access token saved to:', tokenFilePath);
        return;
      } catch {
        console.log('Silent token acquisition failed, starting device code flow...');
      }
    }

    console.log('Starting authentication...');
    console.log('You will see a URL and code to enter shortly...');

    const result = await msalApp.acquireTokenByDeviceCode({
      scopes: SCOPES,
      deviceCodeCallback: (response) => {
        console.log('\n' + response.message);
      }
    });

    fs.writeFileSync(tokenFilePath, JSON.stringify({ token: result.accessToken }));
    const cacheData = msalApp.getTokenCache().serialize();
    fs.writeFileSync(msalCacheFilePath, cacheData);

    console.log('\nAuthentication successful!');
    console.log('Access token saved to:', tokenFilePath);
  } catch (error) {
    console.error('Authentication error:', error);
  }
}

authenticate();
