# TAVA arrival station

The station runs on a Linux box at the desk. A student taps a card and
the screen shows the result.

**NFC is on hold.** Leave migration 059 and `nfc_sign_in` alone until the
centre gives [separate approvals](../HUMANS.md#arrival-station). Use only
the dedicated `arrival_station` account on this device.

## Prepare the box

Use Raspberry Pi OS or Armbian with Python 3.11+ and a USB CCID reader.
Run as root from the repository's `station/` directory on the dedicated box.

```bash
apt install python3-venv python3-dev build-essential swig libpcsclite-dev libccid pcscd pcsc-tools
id tava >/dev/null 2>&1 || useradd --system --user-group --home /opt/tava-station --shell /usr/sbin/nologin tava
python3 -m venv /opt/tava-station/.venv
/opt/tava-station/.venv/bin/pip install '.[nfc]'
install -m 0644 systemd/tava-arrival-station.service /etc/systemd/system/
systemctl daemon-reload
```

## Configure the service

The station reads `config.toml`. Systemd passes the password to the service
from `env`. These commands preserve existing settings and set file permissions.

```bash
dir=/etc/tava-station
install -d -m 0750 -o root -g tava "$dir"
test -e "$dir/config.toml" || install -m 0600 config.example.toml "$dir/config.toml"
test -e "$dir/env" || install -m 0600 /dev/null "$dir/env"
chown root:tava "$dir/config.toml"
chmod 0640 "$dir/config.toml"
chown root:root "$dir/env"
chmod 0600 "$dir/env"
runuser -u tava -- test -r "$dir/config.toml"
```

Set the HTTPS project URL, publishable or legacy anon key and station email
in `config.toml`. Leave `station_password` empty. Put
`TAVA_STATION_PASSWORD=…` in `/etc/tava-station/env`.

## Check an approved installation

Start the service only after the schema, station account and NFC switch
are ready for an approved trial.

```bash
systemctl start tava-arrival-station
systemctl status tava-arrival-station
```

- Open `http://127.0.0.1:8765` on the station to see tap results. If the
  reader does not respond, run `runuser -u tava -- pcsc_scan` as root.
- If sign-in fails, check the connection, credentials, role and trial status.
  The station checks access by calling `arrival_station_tap` with a null UID.
  It expects `unknown_card`. Systemd retries after 60 seconds on failure.
- Staff can sign students in by name on the iPad. If the network is down,
  follow the [paper procedure](../docs/test-kit/STAFF_GUIDE.md).
