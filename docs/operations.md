# Operations

## Local development

- Start dev container in VS Code.
- Run `make check`, `make test`, `make build`.
- Run compose locally: `docker compose -f compose/docker-compose.yml up --build`.

## CI gates

- secret scanning (Gitleaks)
- Dockerfile lint (Hadolint)
- compose validation (`docker compose config`)
- tests
- dependency audit
- image build

## Troubleshooting

- Validate compose manually:
  - `docker compose -f compose/docker-compose.yml config`
  - `docker compose -f compose/docker-compose.portainer.yml config`
- Re-run checks with `./scripts/check.sh`.

If the board reports an unexpected API response, open
`https://bus.example.com/api/health` (substitute your hostname) in the browser. A healthy
origin returns `{"status":"ok","service":"bus"}`. Check the browser Network
panel for the failed request's status, Content-Type and CF-Ray. Compare the
Ray ID with the Bus container logs in Portainer. The app logs API endpoint
names and response statuses, along with the upstream HTTP status for rejected
TfL requests. These logs omit request URLs, coordinates, keys and response
bodies.
