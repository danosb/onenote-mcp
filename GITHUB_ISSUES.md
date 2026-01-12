# GitHub Issues to Report

## Issue 1: Installation fails with unsupported `catalog:` protocol error

**Title:** Installation fails with "Unsupported URL Type 'catalog:'" - npm incompatible with local SDK build

**Description:**

### Problem

The current installation instructions (Step 2 in README.md) tell users to build the local typescript-sdk with npm:

```bash
cd typescript-sdk
npm install
npm run build
```

However, this fails with:

```
npm error code EUNSUPPORTEDPROTOCOL
npm error Unsupported URL Type "catalog:": catalog:runtimeShared
```

### Root Cause

The `catalog:` protocol used in the SDK's package.json is a **pnpm-specific feature** for monorepo dependency management. npm does not support this protocol.

### Solutions

Choose one of the following approaches:

#### Option 1: Use pnpm (recommended for SDK development)

Update the README to use pnpm for the SDK build:

```bash
cd typescript-sdk
pnpm install
pnpm build:all
cd ..
npm install
npm start
```

#### Option 2: Use published npm package (recommended for most users)

Replace the local SDK reference with the published v1.x package:

- Update `package.json`: Change `"@modelcontextprotocol/sdk": "file:./typescript-sdk"` to `"@modelcontextprotocol/sdk": "^1.25.2"`
- Update imports in `onenote-mcp.mjs`:
  ```javascript
  // From:
  import { McpServer } from './typescript-sdk/dist/esm/server/mcp.js';

  // To:
  import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
  ```

This approach:
- ✅ Eliminates the need to build the SDK locally
- ✅ Uses the stable v1.x version of the SDK (currently available on npm)
- ✅ Makes installation simpler and more reliable

### Steps to Reproduce

1. Clone the repo
2. Run Step 2 from README: `cd typescript-sdk && npm install`
3. Error appears immediately

---

## Issue 2: authenticate tool fails silently when called through MCP

**Title:** Device code authentication tool fails without user feedback when called through MCP

**Description:**

### Problem

When calling the `authenticate` tool through the MCP interface, the tool fails without displaying the authentication URL or device code. The user cannot complete the authentication flow because they never see the required information.

The tool either times out or returns an error (e.g., "device_code_expired") because the user never received the authentication prompt, making it impossible to authenticate through MCP.

### Root Cause

In `onenote-mcp.mjs`, the `authenticate` tool uses Azure's `DeviceCodeCredential` which prints the authentication URL and code via `console.error()`:

```javascript
userPromptCallback: (info) => {
  console.error('\n' + info.message);
}
```

When called through the MCP interface, this console output is **not visible to the user**. The tool waits for the user to authenticate, but since they never saw the URL/code, authentication cannot proceed and eventually times out or expires (device codes expire after ~15 minutes).

### Expected Behavior

The `authenticate` tool should **return the device code information through the MCP protocol** so users can see the authentication URL and device code and complete the flow directly through MCP without running a separate script.

### Current Workaround

The tool works correctly when called directly via the standalone script:

```bash
node authenticate.js
```

This displays the authentication prompt in the terminal and allows users to complete authentication manually.

### Suggested Fix

Capture the device code info in the callback and return it in the MCP tool response:

```javascript
server.tool("authenticate", "Start authentication...", async () => {
  let deviceCodeInfo = null;
  const credential = new DeviceCodeCredential({
    clientId: clientId,
    userPromptCallback: (info) => {
      deviceCodeInfo = info; // Capture instead of just printing
    }
  });

  try {
    const tokenResponse = await credential.getToken(scopes);
    // ... save token
    return {
      content: [{
        type: "text",
        text: `Authentication successful! Token saved.`
      }]
    };
  } catch (error) {
    // Return device code info even on error
    if (deviceCodeInfo) {
      return {
        content: [{
          type: "text",
          text: `Visit: ${deviceCodeInfo.verificationUri}\nEnter code: ${deviceCodeInfo.userCode}`
        }]
      };
    }
    throw error;
  }
});
```

### Steps to Reproduce

1. Start the MCP server in Claude Code
2. Call the `authenticate` tool through MCP
3. Observe that no authentication URL or device code is displayed
4. Wait for the tool to fail with a timeout or error message
