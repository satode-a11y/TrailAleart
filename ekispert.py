import json
import logging
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, time, timedelta
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

JST = ZoneInfo('Asia/Tokyo')
BASE = 'https://api.ekispert.jp/v1/json/'
SOURCE = 'https://docs.ekispert.com/v1/api/operationLine/timetable.html'


def entries(value):
    if isinstance(value, dict):
        return [value]
    return value or []


class Ekispert:
    def __init__(self, key):
        self.key = key
        self.pool = ThreadPoolExecutor(max_workers=12)

    def request(self, path, **params):
        query = urlencode({'key': self.key, **params})
        request = Request(BASE + path + '?' + query, headers={'Cache-Control': 'no-cache'})
        with urlopen(request, timeout=5) as response:
            result = json.load(response)['ResultSet']
        if 'Error' in result:
            raise ValueError('Timetable provider returned an error')
        return result

    def safe_request(self, path, **params):
        try:
            return self.request(path, **params)
        except Exception as error:
            # An HTTP exception can include the access key in its URL.
            logging.warning('駅すぱあと %s: %s', path, type(error).__name__)
            return None

    def check_station_timetable(self, name):
        params = {'stationName': name, 'date': datetime.now(JST).strftime('%Y%m%d')}
        index = self.safe_request('operationLine/timetable', **params)
        directions = entries((index or {}).get('TimeTable'))
        if not directions:
            return False
        details = self.safe_request('operationLine/timetable', **params, code=directions[0]['code'])
        return any(table.get('HourTable') for table in entries((details or {}).get('TimeTable')))

    def nearby(self, lat, lon, radius, now):
        status = {'name': '駅すぱあと', 'source': SOURCE, 'state': 'unavailable', 'browserCache': False}
        geo = self.safe_request('geo/station', geoPoint=f'{lat},{lon},wgs84,{int(radius)}',
                                gcs='wgs84', type='train', stationCount=6)
        if geo is None:
            return status, []
        stations = {}
        for point in entries(geo.get('Point')):
            station = point['Station']
            if float(point['Distance']) <= radius:
                stations.setdefault(station['code'], point)
        now = now.astimezone(JST)
        dates = [now.date(), now.date() + timedelta(days=1)]
        if now.hour < 4:
            dates.insert(0, now.date() - timedelta(days=1))

        def timetable(station_code, date, **params):
            return self.safe_request('operationLine/timetable', stationCode=station_code,
                                     date=date.strftime('%Y%m%d'), **params)

        indexes = {(code, date): self.pool.submit(timetable, code, date)
                   for code in stations for date in dates}
        details = []
        partial = False
        successful = 0
        for (code, date), future in indexes.items():
            index = future.result()
            if index is None:
                partial = True
                continue
            successful += 1
            for item in entries(index.get('TimeTable')):
                details.append((code, date, item, self.pool.submit(
                    timetable, code, date, code=item['code']
                )))

        groups = {}
        for code, date, item, future in details:
            detail = future.result()
            if detail is None:
                partial = True
                continue
            for table in entries(detail.get('TimeTable')):
                self.collect(groups, stations[code], date, item, table, now)
        status['state'] = ('partial' if partial else 'checked') if successful or not stations else 'unavailable'
        for group in groups.values():
            group['departures'].sort(key=lambda trip: trip['departure'])
        return status, list(groups.values())

    @staticmethod
    def collect(groups, point, date, item, table, now):
        line = table.get('Line') or item['Line']
        station = point['Station']['Name']
        coord = point['GeoPoint']
        destinations = {str(dest['code']): dest.get('text') for dest in entries(table.get('LineDestination'))}
        origin = datetime.combine(date, time.min, JST)
        for hour in entries(table.get('HourTable')):
            if hour.get('TimeReliability') == 'interval':
                continue
            for minute in entries(hour.get('MinuteTable')):
                timestamp = origin + timedelta(hours=int(hour['Hour']), minutes=int(minute['Minute']))
                if not now <= timestamp <= now + timedelta(hours=36):
                    continue
                for stop in entries(minute.get('Stop')):
                    if str(stop.get('extra', '')).lower() == 'true':
                        continue
                    direction = line.get('Direction') or ''
                    key = (point['Station']['code'], line['Name'], direction)
                    group = groups.setdefault(key, {
                        'stop': station, 'route': line['Name'], 'direction': direction,
                        'mode': 'rail', 'distance': round(float(point['Distance'])),
                        'zone': JST.key, 'provider': '駅すぱあと', 'departures': [],
                    })
                    group['departures'].append({
                        'destination': destinations.get(str(stop.get('destinationCode'))) or '行き先未掲載',
                        'departure': timestamp.timestamp(), 'arrival': None,
                        'lat': float(coord['lati_d']), 'lon': float(coord['longi_d']),
                    })
