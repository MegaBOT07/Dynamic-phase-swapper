import asyncio
import json
import logging
from typing import Dict, Optional

import websockets
from websockets.server import WebSocketServerProtocol

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

# Simple relay state
LATEST_PAYLOAD: Optional[dict] = None
CLIENTS: Dict[WebSocketServerProtocol, str] = {}


def is_phase_command(payload: dict) -> bool:
    phase = payload.get("phase")
    return isinstance(phase, str) and phase.upper() in {"R", "Y", "B", "N"}


def is_phase_data(payload: dict) -> bool:
    phases = payload.get("phases")
    if not isinstance(phases, dict):
        return False
    return all(k in phases for k in ("R", "Y", "B"))


async def broadcast(message: str, sender: WebSocketServerProtocol) -> None:
    dead = []
    for ws in CLIENTS:
        if ws is sender:
            continue
        try:
            await ws.send(message)
        except Exception:
            dead.append(ws)
    for ws in dead:
        CLIENTS.pop(ws, None)


async def handler(ws: WebSocketServerProtocol) -> None:
    CLIENTS[ws] = "client"
    logging.info("Client connected: %s", ws.remote_address)

    # Send latest payload to new client if available
    if LATEST_PAYLOAD:
        try:
            await ws.send(json.dumps(LATEST_PAYLOAD))
        except Exception:
            pass

    try:
        async for message in ws:
            try:
                payload = json.loads(message)
            except json.JSONDecodeError:
                logging.warning("Invalid JSON: %s", message)
                continue

            if is_phase_data(payload):
                global LATEST_PAYLOAD
                LATEST_PAYLOAD = payload
                logging.info("Received phase data")
                await broadcast(json.dumps(payload), ws)
                continue

            if is_phase_command(payload):
                logging.info("Received phase command: %s", payload.get("phase"))
                await broadcast(json.dumps(payload), ws)
                continue

            logging.warning("Unknown payload: %s", payload)
    finally:
        CLIENTS.pop(ws, None)
        logging.info("Client disconnected: %s", ws.remote_address)


async def main() -> None:
    host = "0.0.0.0"
    port = 5000
    logging.info("Starting WebSocket relay on ws://%s:%d", host, port)
    async with websockets.serve(handler, host, port, ping_interval=20, ping_timeout=20):
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
