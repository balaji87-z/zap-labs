# ZAP-LABS shared base image for the XSS labs (06–09).
#
# These labs each run a real headless Chromium (Playwright) as the victim bot. Chromium +
# its OS dependencies are ~1.5 GB; installing them separately in every lab image would
# duplicate that on disk 4×. Instead we install them ONCE here and each lab's runtime
# stage does `FROM zaplabs/base-chromium`, so Docker shares these layers across all four.
#
# Build it before the dependent labs (the harness does this automatically):
#   docker build -t zaplabs/base-chromium labs/_base-chromium
#
# Keep the Playwright version in lockstep with the labs' `playwright` dependency so the
# browser build here matches what the runtime package expects.
FROM node:20-bookworm-slim
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npx --yes playwright@1.49.1 install --with-deps chromium \
 && npm cache clean --force
