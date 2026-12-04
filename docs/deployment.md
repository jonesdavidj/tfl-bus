# Deployment

## Docker Hub

After CI passes on `main`, GitHub Actions publishes the `latest` and full Git
SHA tags to Docker Hub. It uses the GitHub repository's owner and name by
default. Set the Actions variable `DOCKERHUB_IMAGE` to override the image
repository, for example `your-dockerhub-account/bus`. Set the Actions secrets
`DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` to a Docker Hub account and token
with write access to that image repository.

## Portainer stack deployment from GitHub

Use `compose/docker-compose.portainer.yml` in Portainer. Create a shared Docker
network for Bus and your reverse proxy. For example, join both to
`example_bus_ingress` and route `https://bus.example.com` to `http://bus:8080`.
If you use Cloudflare Tunnel and want the board restricted to signed-in users,
protect the hostname with Cloudflare Access before enabling the route.

Set these variables in the Portainer stack:

- `IMAGE_NAME` for the full published image and tag, such as
  `docker.io/your-dockerhub-account/bus:latest`. Alternatively, set
  `DOCKERHUB_IMAGE` to just the image repository to use its `latest` tag.
- `BUS_INGRESS_NETWORK` for the shared Docker network. The example default
  is `example_bus_ingress`.
- `BUS_NETWORK_ALIAS` for the hostname the proxy uses to reach Bus.
  The example default is `bus`.
- `BUS_DIRECTION_CENTRE_NAME` and `BUS_DIRECTION_CENTRE_COORDINATES` to
  override the [direction centre](../README.md#direction-centre).

For an existing stack, set its current image, network and alias explicitly
before redeploying with this Compose file.

In the Portainer stack's **Environment variables**, add `TFL_APP_KEY` as the
name and paste the TfL subscription's revealed primary key as the value.
The secondary key can also be used in the same field. Redeploy the stack to
apply the change. If the field is absent or blank, Bus uses anonymous TfL
access. A configured key rejected by TfL surfaces as a feed error.

## Versioned releases

After CI publishes the full-SHA image for the target commit on `main`, run
**Actions → Release → Run workflow** from `main` with `v2.0.0` for this
release. For later releases, enter the new `vX.Y.Z` version.
The workflow promotes that exact Docker image to the version tag and creates
the matching Git tag. It refuses to replace version tags that point to other
content. Once it succeeds, publish GitHub release notes against that tag.
