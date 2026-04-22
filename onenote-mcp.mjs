#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@microsoft/microsoft-graph-client';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as msal from '@azure/msal-node';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';
import fetch from 'node-fetch';

dotenv.config();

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

function loadMsalCache() {
  try {
    if (fs.existsSync(msalCacheFilePath)) {
      const cacheData = fs.readFileSync(msalCacheFilePath, 'utf8');
      msalApp.getTokenCache().deserialize(cacheData);
    }
  } catch (error) {
    console.error('Error loading MSAL cache:', error.message);
  }
}

function saveMsalCache() {
  try {
    const cacheData = msalApp.getTokenCache().serialize();
    fs.writeFileSync(msalCacheFilePath, cacheData);
  } catch (error) {
    console.error('Error saving MSAL cache:', error.message);
  }
}

loadMsalCache();

const server = new McpServer(
  {
    name: "onenote",
    version: "1.0.0",
    description: "OneNote MCP Server"
  },
  {
    capabilities: {
      tools: {
        listChanged: true
      }
    }
  }
);

let accessToken = null;
let graphClient = null;
let pendingTokenPromise = null;

async function tryAcquireTokenSilent() {
  const accounts = await msalApp.getTokenCache().getAllAccounts();
  if (accounts.length === 0) {
    return null;
  }
  try {
    const result = await msalApp.acquireTokenSilent({
      account: accounts[0],
      scopes: SCOPES,
    });
    return result.accessToken;
  } catch {
    return null;
  }
}

async function validateToken(token) {
  try {
    const response = await fetch('https://graph.microsoft.com/v1.0/me/onenote/notebooks', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    return response.ok;
  } catch {
    return false;
  }
}

function createGraphClientFromToken(token) {
  return Client.initWithMiddleware({
    authProvider: {
      getAccessToken: async () => token
    }
  });
}

async function ensureGraphClient() {
  if (pendingTokenPromise) {
    await pendingTokenPromise;
  }

  if (graphClient && accessToken) {
    return graphClient;
  }

  loadMsalCache();
  const silentToken = await tryAcquireTokenSilent();
  if (silentToken) {
    accessToken = silentToken;
    saveMsalCache();
    fs.writeFileSync(tokenFilePath, JSON.stringify({ token: accessToken }));
    graphClient = createGraphClientFromToken(accessToken);
    return graphClient;
  }

  try {
    if (fs.existsSync(tokenFilePath)) {
      const tokenData = fs.readFileSync(tokenFilePath, 'utf8');
      try {
        const parsedToken = JSON.parse(tokenData);
        accessToken = parsedToken.token;
      } catch {
        accessToken = tokenData;
      }
    }
  } catch (error) {
    console.error("Error reading token file:", error);
  }

  if (accessToken) {
    const isValid = await validateToken(accessToken);
    if (isValid) {
      graphClient = createGraphClientFromToken(accessToken);
      return graphClient;
    }
  }

  accessToken = null;
  graphClient = null;
  try { fs.unlinkSync(tokenFilePath); } catch {}
  throw new Error("Not authenticated. Please run the authenticate tool first.");
}

async function createGraphClient() {
  loadMsalCache();
  const silentToken = await tryAcquireTokenSilent();
  if (silentToken) {
    accessToken = silentToken;
    saveMsalCache();
    fs.writeFileSync(tokenFilePath, JSON.stringify({ token: accessToken }));
    graphClient = createGraphClientFromToken(accessToken);
    return { type: 'token', client: graphClient };
  }

  if (accessToken) {
    const isValid = await validateToken(accessToken);
    if (isValid) {
      graphClient = createGraphClientFromToken(accessToken);
      return { type: 'token', client: graphClient };
    }
    accessToken = null;
    graphClient = null;
    try { fs.unlinkSync(tokenFilePath); } catch {}
  }

  let resolveDeviceCode;
  const deviceCodePromise = new Promise((resolve) => {
    resolveDeviceCode = resolve;
  });

  pendingTokenPromise = msalApp.acquireTokenByDeviceCode({
    scopes: SCOPES,
    deviceCodeCallback: (response) => {
      console.error('\n' + response.message);
      resolveDeviceCode(response.message);
    }
  }).then((result) => {
    accessToken = result.accessToken;
    saveMsalCache();
    fs.writeFileSync(tokenFilePath, JSON.stringify({ token: accessToken }));
    graphClient = createGraphClientFromToken(accessToken);
    pendingTokenPromise = null;
    return { type: 'device_code', client: graphClient };
  }).catch((error) => {
    pendingTokenPromise = null;
    console.error('Authentication error:', error);
    throw new Error(`Authentication failed: ${error.message}`);
  });

  const deviceCodeMessage = await deviceCodePromise;
  return { type: 'device_code_pending', message: deviceCodeMessage, tokenPromise: pendingTokenPromise };
}

server.tool(
  "authenticate",
  "Start the authentication flow with Microsoft Graph",
  async () => {
    try {
      const result = await createGraphClient();
      if (result.type === 'device_code_pending') {
        result.tokenPromise.then(() => {
          console.error('Authentication completed successfully. Token saved.');
        }).catch((err) => {
          console.error('Authentication failed in background:', err.message);
        });
        return {
          content: [
            {
              type: "text",
              text: result.message + "\n\nAfter you complete the sign-in, use any OneNote tool (e.g. listNotebooks) to verify."
            }
          ]
        };
      } else {
        return {
          content: [
            {
              type: "text",
              text: "Already authenticated with a valid access token."
            }
          ]
        };
      }
    } catch (error) {
      console.error("Error in authentication:", error);
      throw new Error(`Authentication failed: ${error.message}`);
    }
  }
);

server.tool(
  "saveAccessToken",
  "Save a Microsoft Graph access token for later use",
  { token: { type: "string", description: "The Microsoft Graph access token" } },
  async (params) => {
    try {
      accessToken = params.token;
      if (!accessToken) {
        throw new Error("No token provided");
      }
      fs.writeFileSync(tokenFilePath, JSON.stringify({ token: accessToken }));
      graphClient = null;
      await ensureGraphClient();
      return {
        content: [
          {
            type: "text",
            text: "Access token saved successfully"
          }
        ]
      };
    } catch (error) {
      console.error("Error saving access token:", error);
      throw new Error(`Failed to save access token: ${error.message}`);
    }
  }
);

server.tool(
  "listNotebooks",
  "List all OneNote notebooks",
  async () => {
    try {
      await ensureGraphClient();
      const response = await graphClient.api("/me/onenote/notebooks").get();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(response.value)
          }
        ]
      };
    } catch (error) {
      console.error("Error listing notebooks:", error);
      throw new Error(`Failed to list notebooks: ${error.message}`);
    }
  }
);

server.tool(
  "getNotebook",
  "Get details of a specific notebook",
  async () => {
    try {
      await ensureGraphClient();
      const response = await graphClient.api(`/me/onenote/notebooks`).get();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(response.value[0])
          }
        ]
      };
    } catch (error) {
      console.error("Error getting notebook:", error);
      throw new Error(`Failed to get notebook: ${error.message}`);
    }
  }
);

server.tool(
  "listSections",
  "List all sections in a notebook",
  async () => {
    try {
      await ensureGraphClient();
      const response = await graphClient.api(`/me/onenote/sections`).get();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(response.value)
          }
        ]
      };
    } catch (error) {
      console.error("Error listing sections:", error);
      throw new Error(`Failed to list sections: ${error.message}`);
    }
  }
);

server.tool(
  "listPages",
  "List all pages in a section",
  async () => {
    try {
      await ensureGraphClient();
      const sectionsResponse = await graphClient.api(`/me/onenote/sections`).get();

      if (sectionsResponse.value.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: "[]"
            }
          ]
        };
      }

      const sectionId = sectionsResponse.value[0].id;
      const response = await graphClient.api(`/me/onenote/sections/${sectionId}/pages`).get();

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(response.value)
          }
        ]
      };
    } catch (error) {
      console.error("Error listing pages:", error);
      throw new Error(`Failed to list pages: ${error.message}`);
    }
  }
);

server.tool(
  "getPage",
  "Get the content of a page",
  async (params) => {
    try {
      console.error("GetPage called with params:", params);
      await ensureGraphClient();

      const pagesResponse = await graphClient.api('/me/onenote/pages').get();
      console.error("Got", pagesResponse.value.length, "pages");

      let targetPage;

      if (params.random_string && params.random_string.length > 0) {
        const pageId = params.random_string;
        console.error("Looking for page with ID:", pageId);

        targetPage = pagesResponse.value.find(p => p.id === pageId);

        if (!targetPage) {
          console.error("No exact match, trying title search");
          targetPage = pagesResponse.value.find(p =>
            p.title && p.title.toLowerCase().includes(params.random_string.toLowerCase())
          );
        }

        if (!targetPage) {
          console.error("No title match, trying partial ID match");
          targetPage = pagesResponse.value.find(p =>
            p.id.includes(pageId) || pageId.includes(p.id)
          );
        }
      } else {
        console.error("No ID provided, using first page");
        targetPage = pagesResponse.value[0];
      }

      if (!targetPage) {
        throw new Error("Page not found");
      }

      console.error("Target page found:", targetPage.title);
      console.error("Page ID:", targetPage.id);

      try {
        const url = `https://graph.microsoft.com/v1.0/me/onenote/pages/${targetPage.id}/content`;
        console.error("Fetching content from:", url);

        const response = await fetch(url, {
          headers: {
            'Authorization': `Bearer ${accessToken}`
          }
        });

        if (!response.ok) {
          throw new Error(`HTTP error! Status: ${response.status} ${response.statusText}`);
        }

        const content = await response.text();
        console.error(`Content received! Length: ${content.length} characters`);

        return {
          content: [
            {
              type: "text",
              text: content
            }
          ]
        };
      } catch (error) {
        console.error("Error getting content:", error);
        return {
          content: [
            {
              type: "text",
              text: `Error retrieving page content: ${error.message}`
            }
          ]
        };
      }
    } catch (error) {
      console.error("Error in getPage:", error);
      return {
        content: [
          {
            type: "text",
            text: `Error in getPage: ${error.message}`
          }
        ]
      };
    }
  }
);

server.tool(
  "createPage",
  "Create a new page in a section",
  async () => {
    try {
      await ensureGraphClient();
      const sectionsResponse = await graphClient.api(`/me/onenote/sections`).get();

      if (sectionsResponse.value.length === 0) {
        throw new Error("No sections found");
      }

      const sectionId = sectionsResponse.value[0].id;

      const simpleHtml = `
        <!DOCTYPE html>
        <html>
          <head>
            <title>New Page</title>
          </head>
          <body>
            <p>This is a new page created via the Microsoft Graph API</p>
          </body>
        </html>
      `;

      const response = await graphClient
        .api(`/me/onenote/sections/${sectionId}/pages`)
        .header("Content-Type", "application/xhtml+xml")
        .post(simpleHtml);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(response)
          }
        ]
      };
    } catch (error) {
      console.error("Error creating page:", error);
      throw new Error(`Failed to create page: ${error.message}`);
    }
  }
);

server.tool(
  "searchPages",
  "Search for pages across notebooks",
  async (params) => {
    try {
      await ensureGraphClient();

      const response = await graphClient.api(`/me/onenote/pages`).get();

      if (params.random_string && params.random_string.length > 0) {
        const searchTerm = params.random_string.toLowerCase();
        const filteredPages = response.value.filter(page => {
          if (page.title && page.title.toLowerCase().includes(searchTerm)) {
            return true;
          }
          return false;
        });

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(filteredPages)
            }
          ]
        };
      } else {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(response.value)
            }
          ]
        };
      }
    } catch (error) {
      console.error("Error searching pages:", error);
      throw new Error(`Failed to search pages: ${error.message}`);
    }
  }
);

async function main() {
  try {
    const transport = new StdioServerTransport();
    await server.connect(transport);

    console.error('Server started successfully.');
    console.error('Use the "authenticate" tool to start the authentication flow,');
    console.error('or use "saveAccessToken" if you already have a token.');

    process.on('SIGINT', () => {
      process.exit(0);
    });
  } catch (error) {
    console.error('Error starting server:', error);
    process.exit(1);
  }
}

main();
