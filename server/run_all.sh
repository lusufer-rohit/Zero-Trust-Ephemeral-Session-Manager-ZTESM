#!/bin/bash

# Ensure we are in the script's directory
cd "$(dirname "$0")" || exit

echo "============================================="
echo "   127HUB COOKIES SERVER & TUNNEL (UBUNTU)   "
echo "============================================="
echo ""

echo "--- CHECKING DEPENDENCIES ---"
if ! command -v node &> /dev/null; then
    echo "[X] Node.js is not installed. Please install Node.js first."
    exit 1
fi

if ! command -v cloudflared &> /dev/null; then
    echo "[X] Cloudflared is not installed. Please install it to use the tunnel."
    echo "Download link: https://pkg.cloudflare.com/index.html"
    exit 1
fi

echo "--- KILLING OLD PROCESSES ---"
pkill -f "node server.js" 2>/dev/null
pkill -f "cloudflared tunnel" 2>/dev/null

echo ""
echo "--- STARTING NODE.JS SERVER ---"
echo "Running npm install..."
npm install >/dev/null 2>&1
echo "Starting Node server in the background..."
nohup node server.js > node_server.log 2>&1 &

echo ""
echo "Waiting for server to initialize..."
sleep 4

echo "--- STARTING CLOUDFLARE TUNNEL ---"
if [ -f "config.yml" ]; then
    # Warn if the config has Windows paths
    if grep -q "C:\\\\" config.yml || grep -q "C:" config.yml; then
        echo ""
        echo "=========================================================================="
        echo "[WARNING] Your config.yml contains Windows paths (like C:\Users\...). "
        echo "On Ubuntu, the credentials path must be a Linux path (e.g., /home/user/...)"
        echo "Please edit config.yml and fix the 'credentials-file' path first."
        echo "=========================================================================="
        echo ""
        read -p "Press Enter to try launching anyway, or Ctrl+C to cancel..."
    fi

    echo "Launching Tunnel..."
    cloudflared tunnel --config config.yml run cookies-server
else
    echo "[!] config.yml not found in the server folder! Please setup the tunnel first."
    read -p "Press Enter to exit..."
fi
