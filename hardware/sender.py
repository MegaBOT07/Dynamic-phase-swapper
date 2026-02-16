import time
import network
import machine
import ubinascii
import uhashlib
import urandom
import ujson
import usocket

# Wi-Fi credentials
WIFI_SSID = "YOUR_SSID"
WIFI_PASSWORD = "YOUR_PASSWORD"

# WebSocket endpoint (ws://host:port/path)
WS_URL = "ws://192.168.1.80:5000"

# Send interval in milliseconds
SEND_INTERVAL_MS = 2000

# UART pins and addresses for PZEM004T v3.0
UART_CONFIGS = [
    {"id": 0, "tx": 1, "rx": 3, "addr": 0x01},
    {"id": 2, "tx": 17, "rx": 16, "addr": 0x02},
    {"id": 1, "tx": 18, "rx": 19, "addr": 0x03},
]

# Optional contactor control pins (set to None to disable)
PHASE_PINS = {
    "R": None,
    "Y": None,
    "B": None,
}

try:
    from pzem004t_v30 import PZEM004Tv30 as PZEMDriver
except ImportError:
    try:
        from pzem004t import PZEM004T as PZEMDriver
    except ImportError:
        PZEMDriver = None


def wifi_connect():
    wlan = network.WLAN(network.STA_IF)
    wlan.active(True)
    if not wlan.isconnected():
        wlan.connect(WIFI_SSID, WIFI_PASSWORD)
        while not wlan.isconnected():
            time.sleep(0.2)
    return wlan


def parse_ws_url(url):
    if not url.startswith("ws://"):
        raise ValueError("Only ws:// URLs are supported in this client")
    remainder = url[5:]
    path_idx = remainder.find("/")
    if path_idx == -1:
        host_port = remainder
        path = "/"
    else:
        host_port = remainder[:path_idx]
        path = remainder[path_idx:]
    if ":" in host_port:
        host, port_str = host_port.split(":", 1)
        port = int(port_str)
    else:
        host = host_port
        port = 80
    return host, port, path


def ws_handshake(sock, host, path):
    key = ubinascii.b2a_base64(urandom(16)).strip().decode()
    request = (
        "GET {path} HTTP/1.1\r\n"
        "Host: {host}\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        "Sec-WebSocket-Key: {key}\r\n"
        "Sec-WebSocket-Version: 13\r\n\r\n"
    ).format(path=path, host=host, key=key)
    sock.send(request.encode())
    resp = sock.recv(1024)
    if b" 101 " not in resp:
        raise OSError("WebSocket handshake failed")


def ws_connect(url):
    host, port, path = parse_ws_url(url)
    addr = usocket.getaddrinfo(host, port)[0][-1]
    sock = usocket.socket()
    sock.connect(addr)
    ws_handshake(sock, host, path)
    sock.settimeout(0.2)
    return sock


def ws_send_text(sock, text):
    payload = text.encode()
    length = len(payload)
    header = bytearray()
    header.append(0x81)  # FIN + text
    if length < 126:
        header.append(0x80 | length)
    elif length < 65536:
        header.append(0x80 | 126)
        header.extend(length.to_bytes(2, "big"))
    else:
        header.append(0x80 | 127)
        header.extend(length.to_bytes(8, "big"))
    mask = urandom(4)
    header.extend(mask)
    masked = bytearray(payload)
    for i in range(length):
        masked[i] ^= mask[i % 4]
    sock.send(header + masked)


def _recv_exact(sock, size):
    data = b""
    while len(data) < size:
        chunk = sock.recv(size - len(data))
        if not chunk:
            raise OSError("socket closed")
        data += chunk
    return data


def ws_recv(sock):
    try:
        header = sock.recv(2)
        if not header:
            return None
    except OSError:
        return None

    opcode = header[0] & 0x0F
    masked = (header[1] & 0x80) != 0
    length = header[1] & 0x7F

    if length == 126:
        length = int.from_bytes(_recv_exact(sock, 2), "big")
    elif length == 127:
        length = int.from_bytes(_recv_exact(sock, 8), "big")

    mask = b""
    if masked:
        mask = _recv_exact(sock, 4)

    payload = _recv_exact(sock, length) if length else b""
    if masked:
        payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))

    if opcode == 0x8:
        raise OSError("WebSocket closed")
    if opcode == 0x9:
        ws_send_text(sock, "")
        return None
    if opcode == 0x1:
        try:
            return payload.decode()
        except UnicodeError:
            return None
    return None


def read_meter(meter):
    v = meter.voltage()
    if v is None or v <= 0:
        return {"voltage": 0.0, "current": 0.0, "power": 0.0, "energy": 0.0, "frequency": 0.0, "powerFactor": 0.0}
    return {
        "voltage": float(v),
        "current": float(meter.current() or 0.0),
        "power": float(meter.power() or 0.0),
        "energy": float(meter.energy() or 0.0),
        "frequency": float(meter.frequency() or 0.0),
        "powerFactor": float(meter.pf() or 0.0),
    }


def apply_phase_command(phase):
    if phase not in ("R", "Y", "B", "N"):
        return
    for p, pin_num in PHASE_PINS.items():
        if pin_num is None:
            continue
        pin = machine.Pin(pin_num, machine.Pin.OUT)
        pin.value(1 if p == phase else 0)


def build_payload(readings):
    return {
        "timestamp": time.time(),
        "phases": readings,
    }


def main():
    if PZEMDriver is None:
        raise ImportError("PZEM driver not found. Install pzem004t_v30 or pzem004t module.")

    wifi_connect()

    meters = {}
    for cfg in UART_CONFIGS:
        uart = machine.UART(cfg["id"], baudrate=9600, tx=cfg["tx"], rx=cfg["rx"], bits=8, parity=None, stop=1)
        meters[cfg["addr"]] = PZEMDriver(uart, cfg["addr"])

    sock = ws_connect(WS_URL)
    last_send = 0

    while True:
        now = time.ticks_ms()
        if time.ticks_diff(now, last_send) >= SEND_INTERVAL_MS:
            readings = {
                "R": read_meter(meters[0x01]),
                "Y": read_meter(meters[0x02]),
                "B": read_meter(meters[0x03]),
            }
            payload = build_payload(readings)
            ws_send_text(sock, ujson.dumps(payload))
            last_send = now

        msg = ws_recv(sock)
        if msg:
            try:
                data = ujson.loads(msg)
            except ValueError:
                data = None
            if isinstance(data, dict) and "phase" in data:
                apply_phase_command(str(data["phase"]).upper())


if __name__ == "__main__":
    main()
