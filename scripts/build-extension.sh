#!/bin/bash
set -euo pipefail

# Build the .mcpb extension bundle for Claude Desktop distribution
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
STAGE_DIR="$PROJECT_DIR/.mcpb-stage"
OUTPUT_DIR="$PROJECT_DIR/dist"

echo "Building mcp-server-onenote extension..."

# 1. Clean and create staging directory
rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR/server"

# 2. Copy manifest
cp "$PROJECT_DIR/manifest.json" "$STAGE_DIR/"

# 3. Copy server entry point
cp "$PROJECT_DIR/onenote-mcp.mjs" "$STAGE_DIR/server/"

# 4. Install production dependencies in staging using the lockfile for reproducibility
cp "$PROJECT_DIR/package.json" "$STAGE_DIR/"
cp "$PROJECT_DIR/package-lock.json" "$STAGE_DIR/"

echo "Installing production dependencies..."
cd "$STAGE_DIR"
npm ci --omit=dev 2>&1 | tail -3

# 5. Pack the extension
mkdir -p "$OUTPUT_DIR"
cd "$PROJECT_DIR"
echo "Packing extension..."
mcpb pack "$STAGE_DIR" "$OUTPUT_DIR/mcp-server-onenote.mcpb"

# 6. Clean up staging
rm -rf "$STAGE_DIR"

echo ""
echo "Extension built: $OUTPUT_DIR/mcp-server-onenote.mcpb"
echo "Distribute this file to users — they double-click to install in Claude Desktop."
