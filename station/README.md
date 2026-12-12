# TAVA arrival station

**Production rollout is on hold.** Leave migration 059 and `nfc_sign_in`
alone pending human approval. Start the service only for an approved pilot
where the schema, dedicated `arrival_station` account and flag are ready.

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

The service reads the TOML. Systemd reads the password file. Rerunning
these commands preserves both files and repairs their permissions.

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

## Pilot troubleshooting

- Check the reader with `pcsc_scan` as `tava`. Open the cue page locally at
  `http://127.0.0.1:8765`.
- At sign-in, `arrival_station_tap` must return `unknown_card` for a null UID.
  If sign-in fails, check connectivity, credentials, role and pilot status.
  Systemd retries after 60 seconds.
- Staff can override on the iPad. If offline, use paper and reconcile on the web.
