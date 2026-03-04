#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@microsoft/microsoft-graph-client';
import { DeviceCodeCredential } from '@azure/identity';
import { JSDOM } from 'jsdom';
import { z } from 'zod';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';
import fetch from 'node-fetch';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const tokenFilePath = path.join(__dirname, '.access-token.txt');

// Client ID for Microsoft Graph API (Graph Explorer public client — no secret needed)
const clientId = '14d82eec-204b-4c2f-b7e8-296a70dab67e';
const scopes = ['Notes.Read.All', 'Notes.ReadWrite.All', 'User.Read'];

// ── Token helpers ────────────────────────────────────────────────────────────

function readStoredToken() {
  try {
    if (!fs.existsSync(tokenFilePath)) return null;
    const raw = fs.readFileSync(tokenFilePath, 'utf8');
    try {
      return JSON.parse(raw).token ?? null;
    } catch {
      return raw.trim() || null; // legacy plain-text format
    }
  } catch {
    return null;
  }
}

function writeStoredToken(token) {
  fs.writeFileSync(tokenFilePath, JSON.stringify({ token }));
}

// ── Graph client ─────────────────────────────────────────────────────────────

let accessToken = readStoredToken() ?? process.env.GRAPH_ACCESS_TOKEN ?? null;
let graphClient = accessToken ? buildGraphClient(accessToken) : null;

function buildGraphClient(token) {
  return Client.initWithMiddleware({
    authProvider: { getAccessToken: async () => token }
  });
}

async function ensureGraphClient() {
  if (!graphClient) {
    // Re-read token from disk in case authenticate was run externally
    accessToken = readStoredToken();
    if (!accessToken) {
      throw new Error('Not authenticated. Use the "authenticate" tool first.');
    }
    graphClient = buildGraphClient(accessToken);
  }
  return graphClient;
}

// ── HTML → plain text ─────────────────────────────────────────────────────────

function htmlToText(html) {
  try {
    const dom = new JSDOM(html);
    const doc = dom.window.document;
    doc.querySelectorAll('script, style').forEach(el => el.remove());
    return doc.body.textContent.replace(/\s+/g, ' ').trim();
  } catch {
    return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  }
}

// ── MCP server ────────────────────────────────────────────────────────────────

const server = new McpServer(
  { name: 'onenote', version: '1.0.0', description: 'OneNote MCP Server' },
  { capabilities: { tools: { listChanged: true } } }
);

// authenticate — triggers device code flow if no token is stored
server.tool(
  'authenticate',
  'Start the Microsoft authentication flow (device code)',
  {},
  async () => {
    if (accessToken) {
      return { content: [{ type: 'text', text: 'Already authenticated.' }] };
    }

    const credential = new DeviceCodeCredential({
      clientId,
      userPromptCallback: (info) => console.error('\n' + info.message),
    });

    try {
      const tokenResponse = await credential.getToken(scopes);
      accessToken = tokenResponse.token;
      writeStoredToken(accessToken);
      graphClient = buildGraphClient(accessToken);
      return {
        content: [{
          type: 'text',
          text: 'Authentication successful. Token saved. You can now use OneNote tools.'
        }]
      };
    } catch (error) {
      throw new Error(`Authentication failed: ${error.message}`);
    }
  }
);

// saveAccessToken — lets a user paste a token they obtained externally
server.tool(
  'saveAccessToken',
  'Save a Microsoft Graph access token you already have',
  { token: z.string().min(1).describe('The Microsoft Graph access token') },
  async ({ token }) => {
    accessToken = token;
    writeStoredToken(token);
    graphClient = buildGraphClient(token);
    return { content: [{ type: 'text', text: 'Access token saved successfully.' }] };
  }
);

// listNotebooks
server.tool(
  'listNotebooks',
  'List all OneNote notebooks',
  {},
  async () => {
    const client = await ensureGraphClient();
    const response = await client.api('/me/onenote/notebooks').get();
    const notebooks = response.value.map(nb => ({
      id: nb.id,
      name: nb.displayName,
      lastModified: nb.lastModifiedDateTime,
    }));
    return { content: [{ type: 'text', text: JSON.stringify(notebooks, null, 2) }] };
  }
);

// getNotebook — gets sections for a specific notebook by id or name
server.tool(
  'getNotebook',
  'Get sections inside a specific notebook',
  { notebookId: z.string().min(1).describe('The notebook ID') },
  async ({ notebookId }) => {
    const client = await ensureGraphClient();
    const response = await client
      .api(`/me/onenote/notebooks/${notebookId}/sections`)
      .get();
    const sections = response.value.map(s => ({ id: s.id, name: s.displayName }));
    return { content: [{ type: 'text', text: JSON.stringify(sections, null, 2) }] };
  }
);

// listSections — lists every section across all notebooks
server.tool(
  'listSections',
  'List all sections across all notebooks',
  {},
  async () => {
    const client = await ensureGraphClient();
    const response = await client.api('/me/onenote/sections').get();
    const sections = response.value.map(s => ({
      id: s.id,
      name: s.displayName,
      notebookId: s.parentNotebook?.id,
      notebookName: s.parentNotebook?.displayName,
    }));
    return { content: [{ type: 'text', text: JSON.stringify(sections, null, 2) }] };
  }
);

// listPages — lists pages, optionally filtered to a specific section
server.tool(
  'listPages',
  'List pages, optionally filtered to a specific section',
  {
    sectionId: z.string().optional().describe(
      'Section ID to filter by. If omitted, pages from all sections are returned.'
    ),
  },
  async ({ sectionId }) => {
    const client = await ensureGraphClient();
    let pages;

    if (sectionId) {
      const response = await client
        .api(`/me/onenote/sections/${sectionId}/pages`)
        .get();
      pages = response.value;
    } else {
      const response = await client.api('/me/onenote/pages').get();
      pages = response.value;
    }

    const result = pages.map(p => ({
      id: p.id,
      title: p.title,
      sectionId: p.parentSection?.id,
      sectionName: p.parentSection?.displayName,
      lastModified: p.lastModifiedDateTime,
    }));
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  }
);

// getPage — fetches page content by ID or title, returns readable plain text
server.tool(
  'getPage',
  'Get the content of a OneNote page by ID or title',
  {
    pageId: z.string().optional().describe('The exact page ID'),
    title: z.string().optional().describe(
      'Page title (or partial title) to search for when pageId is unknown'
    ),
  },
  async ({ pageId, title }) => {
    const client = await ensureGraphClient();

    let targetId = pageId;

    if (!targetId) {
      if (!title) throw new Error('Provide either pageId or title.');
      const response = await client.api('/me/onenote/pages').get();
      const match = response.value.find(p =>
        p.title?.toLowerCase().includes(title.toLowerCase())
      );
      if (!match) throw new Error(`No page found with title containing "${title}".`);
      targetId = match.id;
    }

    const url = `https://graph.microsoft.com/v1.0/me/onenote/pages/${targetId}/content`;
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!response.ok) {
      throw new Error(`Graph API error: ${response.status} ${response.statusText}`);
    }

    const html = await response.text();
    const text = htmlToText(html);
    return { content: [{ type: 'text', text }] };
  }
);

// createPage — creates a page with user-supplied title and content
server.tool(
  'createPage',
  'Create a new OneNote page in a section',
  {
    title: z.string().min(1).describe('Title for the new page'),
    content: z.string().optional().describe(
      'Body text for the new page. Plain text; HTML tags are accepted.'
    ),
    sectionId: z.string().optional().describe(
      'Section ID to create the page in. If omitted, the first available section is used.'
    ),
  },
  async ({ title, content = '', sectionId }) => {
    const client = await ensureGraphClient();

    let targetSectionId = sectionId;
    if (!targetSectionId) {
      const sectionsResponse = await client.api('/me/onenote/sections').get();
      if (!sectionsResponse.value.length) throw new Error('No sections found.');
      targetSectionId = sectionsResponse.value[0].id;
    }

    const html = `<!DOCTYPE html>
<html>
  <head><title>${title}</title></head>
  <body><h1>${title}</h1>${content ? `<p>${content}</p>` : ''}</body>
</html>`;

    const response = await client
      .api(`/me/onenote/sections/${targetSectionId}/pages`)
      .header('Content-Type', 'application/xhtml+xml')
      .post(html);

    return {
      content: [{
        type: 'text',
        text: `Page created: "${response.title}" (ID: ${response.id})`
      }]
    };
  }
);

// searchPages — searches page titles across all notebooks
server.tool(
  'searchPages',
  'Search for pages by title across all notebooks',
  {
    query: z.string().min(1).describe('Search term to match against page titles'),
  },
  async ({ query }) => {
    const client = await ensureGraphClient();
    const response = await client.api('/me/onenote/pages').get();
    const term = query.toLowerCase();
    const matches = response.value.filter(p =>
      p.title?.toLowerCase().includes(term)
    );
    const result = matches.map(p => ({
      id: p.id,
      title: p.title,
      sectionName: p.parentSection?.displayName,
      lastModified: p.lastModifiedDateTime,
    }));
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  }
);

// ── Start ─────────────────────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('OneNote MCP server started.');
  console.error(accessToken
    ? 'Token loaded — ready to use.'
    : 'No token found. Use the "authenticate" tool to sign in.'
  );
  process.on('SIGINT', () => process.exit(0));
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
