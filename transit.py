import csv
import io
import math
from collections import defaultdict
from datetime import datetime, timedelta
from zipfile import ZipFile
from zoneinfo import ZoneInfo


def seconds(value):
    hours, minutes, seconds = map(int, value.split(':'))
    return hours * 3600 + minutes * 60 + seconds


def distance(lat, lon, target_lat, target_lon):
    a, b = map(math.radians, (lat, target_lat))
    h = math.sin((b-a)/2)**2 + math.cos(a)*math.cos(b)*math.sin(math.radians(target_lon-lon)/2)**2
    return 12742000 * math.asin(min(1, math.sqrt(h)))


class Timetable:
    def __init__(self, data, legacy_encodings=None):
        with ZipFile(io.BytesIO(data)) as archive:
            def rows(file, required=True):
                try:
                    entry = archive.open(file + '.txt')
                except KeyError:
                    if required:
                        raise
                    return
                fallback = (legacy_encodings or {}).get(file)
                if fallback:
                    with entry:
                        content = entry.read()
                    try:
                        decoded = content.decode('utf-8-sig')
                    except UnicodeDecodeError:
                        decoded = content.decode(fallback)
                    with io.StringIO(decoded, newline='') as stream:
                        yield from csv.DictReader(stream)
                    return
                with io.TextIOWrapper(entry, encoding='utf-8-sig', newline='') as stream:
                    yield from csv.DictReader(stream)

            self.stops = {r['stop_id']: r for r in rows('stops')}
            self.routes = {r['route_id']: r for r in rows('routes')}
            self.trips = {r['trip_id']: r for r in rows('trips')}
            self.calendar = {r['service_id']: r for r in rows('calendar', False)}
            self.exceptions = {(r['service_id'], r['date']): r['exception_type']
                               for r in rows('calendar_dates', False)}
            self.zone = ZoneInfo(next(rows('agency'))['agency_timezone'])
            frequency_trips = {r['trip_id'] for r in rows('frequencies', False)}
            self.times = defaultdict(list)
            self.terminals = {}
            self.max_departure = 0
            for r in rows('stop_times'):
                trip_id, stop_id = r['trip_id'], r['stop_id']
                sequence = int(r['stop_sequence'])
                if sequence > self.terminals.get(trip_id, (-1, ''))[0]:
                    self.terminals[trip_id] = (sequence, stop_id)
                if (r.get('pickup_type') == '1' or trip_id in frequency_trips
                        or not r.get('departure_time') or stop_id not in self.stops):
                    continue
                departure = seconds(r['departure_time'])
                arrival = seconds(r['arrival_time']) if r.get('arrival_time') else None
                self.times[stop_id].append((trip_id, sequence, departure, arrival, r.get('stop_headsign')))
                self.max_departure = max(self.max_departure, departure)

    def search(self, lat, lon, radius, now, mode):
        now = now.astimezone(self.zone)
        horizon = now + timedelta(hours=36)
        offsets = range(-(self.max_departure // 86400), 3)
        service_days = []
        weekdays = ('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday')
        for offset in offsets:
            date = now.date() + timedelta(days=offset)
            # GTFS defines its service-day start as local noon minus 12 hours.
            base = datetime.combine(date, datetime.min.time().replace(hour=12), self.zone).timestamp() - 43200
            service_days.append((date.strftime('%Y%m%d'), weekdays[date.weekday()], base))

        groups = {}
        for stop_id, times in self.times.items():
            stop = self.stops[stop_id]
            if not stop.get('stop_lat') or not stop.get('stop_lon'):
                continue
            stop_lat, stop_lon = float(stop['stop_lat']), float(stop['stop_lon'])
            meters = distance(lat, lon, stop_lat, stop_lon)
            if meters > radius:
                continue
            parent = self.stops.get(stop.get('parent_station')) or stop
            for trip_id, sequence, departure, arrival, sign in times:
                trip = self.trips[trip_id]
                last_sequence, last_stop = self.terminals[trip_id]
                if sequence == last_sequence:
                    continue
                route = self.routes[trip['route_id']]
                service = trip['service_id']
                calendar = self.calendar.get(service)
                direction = trip.get('direction_id') or ''
                headsign = sign or trip.get('trip_headsign') or self.stops.get(last_stop, {}).get('stop_name') or '行き先未掲載'
                key = (parent['stop_id'], trip['route_id'], direction or headsign)
                for date, day, base in service_days:
                    exception = self.exceptions.get((service, date))
                    active = exception == '1' if exception else (
                        calendar and calendar['start_date'] <= date <= calendar['end_date'] and calendar[day] == '1')
                    timestamp = base + departure
                    if not active or not now.timestamp() <= timestamp <= horizon.timestamp():
                        continue
                    group = groups.setdefault(key, {
                        'stop': parent['stop_name'], 'route': route.get('route_short_name') or route.get('route_long_name') or trip['route_id'],
                        'direction': direction, 'mode': mode, 'distance': round(meters), 'zone': self.zone.key,
                        'departures': [],
                    })
                    group['distance'] = min(round(meters), group['distance'])
                    group['departures'].append({
                        'trip': trip_id, 'date': date, 'destination': headsign, 'departure': timestamp,
                        'arrival': base + arrival if arrival is not None else None,
                        'lat': stop_lat, 'lon': stop_lon,
                    })

        for group in groups.values():
            group['departures'].sort(key=lambda d: d['departure'])
            unique = {}
            for trip in group['departures']:
                unique.setdefault((trip['trip'], trip['date']), trip)
            group['departures'] = list(unique.values())
        return groups.values()
