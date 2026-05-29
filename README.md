# animus-subject-quay-tags

Quay repository tag subject backend for Animus.

## Install

```bash
animus plugin install launchapp-dev/animus-subject-quay-tags --signature-policy strict
```

## Configuration

Required environment:

- `QUAY_REPOSITORY`

Optional environment:

- `QUAY_API_URL` defaults to `https://quay.io/api/v1`.
- `QUAY_TAG` filters a specific tag locally.
- `QUAY_QUERY` applies a local text query to list calls.
- `QUAY_LIMIT` sets the list page size from 1 to 1000; default is 100.
- `QUAY_ONLY_ACTIVE_TAGS` controls the Quay `onlyActiveTags` query; default is `true`.

Repository refs can be shaped as `namespace/repository` or
`quay.io/namespace/repository`, for example `centos/centos`.

## Subject Kind

This plugin serves `quay.tag` subjects. Subject ids are shaped as:

```text
quay.tag:centos/centos:latest
```

The plugin lists and reads Quay repository tags. Manifest digest, manifest-list
state, sparse state, tag start/end timestamps, expiration, size, child manifest
counts, child manifest presence, and reversion state are preserved in `custom`.
