import argparse
import hashlib
import json
import logging
import math
import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from transit import Timetable

ROOT = Path(__file__).resolve().parent

def download(url, headers, limit):
    with urlopen(Request(url, headers=headers), timeout=9) as response:
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError('Feed exceeds size limit')
        return data, response.headers


class Feed:
    def __init__(self, config, db):
        self.config = config
        self.url = config['url']
        self.db = db
        self.lock = threading.Lock()
        self.digest = None
        self.table = None

    def load(self):
        with self.lock, sqlite3.connect(self.db) as db:
            db.execute('CREATE TABLE IF NOT EXISTS schedules (url PRIMARY KEY, data BLOB, etag TEXT, modified TEXT, saved INTEGER)')
            cached = db.execute('SELECT data, etag, modified, saved FROM schedules WHERE url = ?', (self.url,)).fetchone()
            data, etag, modified, saved = cached or (None, None, None, None)
            headers = {'Cache-Control': 'no-cache'}
            if etag:
                headers['If-None-Match'] = etag
            if modified:
                headers['If-Modified-Since'] = modified
            try:
                fresh, meta = download(self.url, headers, 64 * 1024 * 1024)
                table = self.parse(fresh)
                updated = int(datetime.now(timezone.utc).timestamp()) if fresh != data else saved
                db.execute('INSERT OR REPLACE INTO schedules VALUES (?, ?, ?, ?, ?)',
                           (self.url, fresh, meta.get('ETag'), meta.get('Last-Modified'), updated))
                return table, 'checked', updated
            except HTTPError as error:
                if error.code == 304 and data:
                    return self.parse(data), 'checked', saved
                logging.warning('%s の時刻表取得に失敗 (HTTP %s)', self.config['id'], error.code)
            except Exception as error:
                logging.warning('%s の時刻表取得に失敗 (%s)', self.config['id'], type(error).__name__)
            return (self.parse(data), 'cached', saved) if data else (None, 'unavailable', None)

    def parse(self, data):
        digest = hashlib.sha256(data).digest()
        if digest != self.digest:
            self.table = Timetable(data, self.config.get('legacy_encodings'))
            self.digest = digest
        return self.table

    def vehicles(self, now):
        url = self.config.get('vehicle_url')
        if not url:
            return {}
        try:
            from google.transit import gtfs_realtime_pb2
            payload, _ = download(url, {'Cache-Control': 'no-cache'}, 8 * 1024 * 1024)
            message = gtfs_realtime_pb2.FeedMessage.FromString(payload)
            vehicles = {}
            for entity in message.entity:
                car = entity.vehicle
                timestamp = car.timestamp or message.header.timestamp
                if (not entity.HasField('vehicle') or not car.HasField('position') or not car.trip.trip_id
                        or not car.position.IsInitialized() or not -30 <= now.timestamp() - timestamp <= 180):
                    continue
                lat, lon = car.position.latitude, car.position.longitude
                if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                    continue
                key = (car.trip.trip_id, car.trip.start_date)
                if key not in vehicles or timestamp > vehicles[key]['timestamp']:
                    vehicles[key] = {'lat': lat, 'lon': lon, 'timestamp': timestamp}
            return vehicles
        except Exception as error:
            logging.warning('%s の車両位置取得に失敗 (%s)', self.config['id'], type(error).__name__)
            return {}

    def nearby(self, lat, lon, radius, now):
        table, state, saved = self.load()
        config = self.config
        status = {key: config.get(key) for key in ('name', 'source', 'license')}
        status.update(state=state, saved=saved, vehicleSupported=bool(config.get('vehicle_url')))
        if table is None:
            return status, []
        groups = list(table.search(lat, lon, radius, now, config['mode']))
        vehicles = self.vehicles(datetime.now(timezone.utc)) if groups else {}
        for group in groups:
            group['provider'] = config['name']
            for trip in group['departures']:
                vehicle = vehicles.get((trip['trip'], trip['date']))
                if not vehicle and trip['date'] == now.astimezone(table.zone).strftime('%Y%m%d'):
                    vehicle = vehicles.get((trip['trip'], ''))
                if vehicle and 0 <= trip['departure'] - now.timestamp() <= 7200:
                    trip['vehicle'] = vehicle
        return status, groups


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, feeds, **kwargs):
        self.feeds = feeds
        super().__init__(*args, directory=str(ROOT / 'public'), **kwargs)

    def log_message(self, format, *args):
        # Avoid putting device coordinates from query strings in access logs.
        pass

    def json_response(self, payload, status=200):
        data = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        url = urlsplit(self.path)
        if url.path != '/api/nearby':
            return self.send_error(404)
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 2048:
                raise ValueError
            query = json.loads(self.rfile.read(length))
            lat, lon, radius = (float(query[key]) for key in ('lat', 'lon', 'radius'))
            modes = set(query['modes'])
            if not (-90 <= lat <= 90 and -180 <= lon <= 180 and 50 <= radius <= 10000
                    and modes <= {'rail', 'bus'} and math.isfinite(radius)):
                raise ValueError
        except (KeyError, TypeError, ValueError):
            return self.json_response({'error': '検索条件を確認してください。'}, 400)
        now = datetime.now(timezone.utc)
        selected = [feed for feed in self.feeds if feed.config['mode'] in modes]
        groups, sources = [], []
        with ThreadPoolExecutor(max_workers=4) as pool:
            for source, results in pool.map(lambda f: f.nearby(lat, lon, radius, now), selected):
                sources.append(source)
                groups.extend(results)
        groups.sort(key=lambda group: (group['distance'], group['stop'], group['route'], group['direction']))
        self.json_response({'groups': groups, 'sources': sources, 'searchedAt': now.timestamp()})


def main():
    args = argparse.ArgumentParser()
    args.add_argument('--host', default='127.0.0.1')
    args.add_argument('--port', type=int, default=8000)
    args.add_argument('--feeds', type=Path, default=ROOT / 'feeds.json')
    args.add_argument('--cache', type=Path, default=ROOT / '.cache' / 'timetables.sqlite3')
    options = args.parse_args()
    options.cache.parent.mkdir(parents=True, exist_ok=True)
    feeds = [Feed(config, options.cache) for config in json.loads(options.feeds.read_text(encoding='utf-8'))]
    server = ThreadingHTTPServer((options.host, options.port), partial(Handler, feeds=feeds))
    print(f'Trail Alert · http://{options.host}:{server.server_port}', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
