# Bus

A self-hosted London bus departure board styled after Rail. Start with K3, 281 or 71
and a travel direction to see predictions for the nearest stop served in that
direction. Open **Nearby stops** to see all bus routes at the closest TfL stop
within 1 km, or choose another nearby stop from the list.

Directions show the TfL route terminus. If the route passes near the configured
centre, directions can also show **Towards London** or **Away from London**
relative to your boarding stop. Bus prefers a saved direction, then a
direction towards the centre, then the closest boarding stop. Individual buses
can terminate early, so the board shows each bus's predicted destination.
Distances are straight-line estimates.

Select a bus row to see the TfL stop predictions up to your boarding stop.
The first prediction gives an idea of where the bus is on its approach.
TfL may omit stops and does not provide an exact vehicle position in this view.

<img width="756" height="619" alt="tfl-bus" src="https://github.com/user-attachments/assets/1ef4926d-b3e5-4556-b180-ca15f2703518" />

## Run Bus with Docker

You need Docker and access to a prebuilt Bus image. You can run the image on
your own machine without cloning this repository or building anything.

### Pull from Docker Hub

Replace `your-dockerhub-account` with the image owner, then pull the image and start the container. If
Docker Hub asks you to sign in, run `docker login` with an account that has
access to the image.

```sh
docker pull your-dockerhub-account/tfl-bus:latest
docker run -d --name tfl-bus --restart unless-stopped -p 8080:8080 your-dockerhub-account/tfl-bus:latest
```

### Use Portainer instead

Create a stack using the web editor and paste this Compose file.

```yaml
services:
  bus:
    image: your-dockerhub-account/tfl-bus:latest
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      TFL_APP_KEY: ${TFL_APP_KEY:-}
      BUS_DIRECTION_CENTRE_NAME: ${BUS_DIRECTION_CENTRE_NAME:-}
      BUS_DIRECTION_CENTRE_COORDINATES: ${BUS_DIRECTION_CENTRE_COORDINATES:-}
```

For a private image, add its registry credentials to Portainer before deploying.
Leave `TFL_APP_KEY` unset for anonymous access. To use a TfL subscription key
with `docker run`, make it available as the `TFL_APP_KEY` environment variable
and add `--env TFL_APP_KEY` before the image name.

### Open the board

Open [localhost:8080](http://localhost:8080) on the Docker machine. From another
device, use the Docker host’s address and port 8080. Browser geolocation needs
HTTPS when accessing the board from another device. You can enter home
coordinates manually over HTTP.

Open the **Settings** cog to search TfL bus routes by number (such as N281) or by
destination. Results show route endpoints. Add or remove routes, use the arrows
to reorder the tabs, and choose which route or view opens on startup. These
settings are saved in your browser.

Set home with latitude and longitude for a precise location, or enter a full UK
postcode for an approximate location. The app uses Postcodes.io to resolve the
postcode when you save it. **Use current coordinates** fills in your device
position while you're at home. Home is saved per browser and used on startup.
**Use my location** switches to your current position when granted. **Use home**
switches back. Nearby stops sends the selected coordinates through the app to TfL.

If a route has no live predictions, the board checks the stop's regular TfL
timetable. It shows an outside-service-hours message when the timetable covers
that stop and direction and supports that conclusion. Live feed failures appear
as errors.

## Direction centre

The centre defaults to London at `51.5074,-0.1278`. Stops within 400 metres
of that point count as centre stops. To choose another centre, set both
`BUS_DIRECTION_CENTRE_NAME` and `BUS_DIRECTION_CENTRE_COORDINATES`
(a `latitude,longitude` pair) in the Portainer stack or pass them to
`docker run` with `--env`. For example, use `Westminster` and
`51.5007,-0.1246`.

## TfL API access

**Live TfL data works without an API key.** Bus uses anonymous access when
`TFL_APP_KEY` is unset or blank.

| TfL access | Request limit |
| --- | --- |
| Anonymous | 50 requests per minute |
| **500 requests a minute** subscription | 500 requests per minute |

Both options provide the live route, stop and arrival data used by the board.
For the higher limit, subscribe in the
[TfL developer portal](https://api-portal.tfl.gov.uk/products) and set your
subscription key as `TFL_APP_KEY` on the server or in your Portainer stack.

The board refreshes predictions every 30 seconds while visible. It displays
a feed error when TfL is unavailable and an empty state when TfL returns no
predictions. The app's health endpoint is `/api/health`.
