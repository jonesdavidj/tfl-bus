# Architecture

A standard-library Python HTTP server serves the departure board and mediates
requests to the TfL Unified API. The browser stores home coordinates in local
storage and sends the selected coordinates only when finding a stop. The
server keeps route sequences and recent arrivals in a bounded in-memory cache
and omits request URLs from logs.

- `GET /api/route?line=K3&lat=…&lon=…` finds the nearest boarding stop for
  each direction using TfL's ordered route sequences.
- `GET /api/nearby?lat=…&lon=…` returns up to eight TfL bus stops within 1 km,
  ordered by distance.
- `GET /api/stop/{naptanId}/arrivals` returns upcoming bus predictions for the
  physical stop. The route view filters these predictions by route and checks
  direction at stops shared by both directions.
- `GET /api/health` checks the app process.
