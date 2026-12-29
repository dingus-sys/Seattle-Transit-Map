// Where live data comes from. No keys here: the proxy holds them and answers "key=proxy".
export const PROXY = 'https://transit-proxy.kaparulin95.workers.dev';
export const OBA = PROXY + '/oba/api';
export const SEA = PROXY + '/wsdot/ferries/api', ROADS = PROXY + '/wsdot/traffic/api/HighwayAlerts/HighwayAlertsREST.svc/GetAlertsAsJson?AccessCode=proxy';
export const AGENCIES = ['1', '40', '29', '23', '3', '97', '95', '20'];                   // one after another, starting at a different one each round
export const BY_REST = new Set(['95']);                                                   // the ferries' feed leaves out which route a boat is on; this one has it
export const KNOWS_MORE = ['1', '40', '29', '3', '97'];                                   // says how late and which way
export const OWN = [
  { agency: '19', at: 'https://its.rideralerts.com/InfoPoint/GTFS-Realtime.ashx?Type=VehiclePosition', notices: 'https://its.rideralerts.com/InfoPoint/GTFS-Realtime.ashx?Type=Alert' },
  { agency: 'island', at: 'https://passio3.com/islandtransit/passioTransit/gtfs/realtime/vehiclePositions', notices: 'https://passio3.com/islandtransit/passioTransit/gtfs/realtime/serviceAlerts' },
  { agency: 'wta', at: 'https://bustracker.ridewta.com/gtfsrt/vehicles', notices: 'https://bustracker.ridewta.com/gtfsrt/alerts' },
  { agency: 'skagit', at: PROXY + '/skagit/GTFS/GTFS_VehiclePositions.pb', notices: PROXY + '/skagit/GTFS/GTFS_ServiceAlerts.pb' },
];
