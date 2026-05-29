import { describe, expect, it } from "vitest";
import {
  labelsFromTag,
  matchesFilters,
  nativeStatus,
  parseBool,
  parseLimit,
  parseRepositoryRef,
  parseTagId,
  statusFromTag,
  subjectFromTag,
  tagSubjectId,
  tagsFromResponse,
  tagsPath,
  toIsoFromHttpDate,
  toIsoFromSeconds,
} from "./index";

const ref = parseRepositoryRef("quay.io/centos/centos");
const config = {
  apiUrl: "https://quay.io/api/v1",
  repository: "centos/centos",
  parsedRepository: ref,
  limit: 100,
  onlyActiveTags: true,
};

const response = {
  page: 1,
  has_additional: true,
  tags: [
    {
      name: "latest",
      reversion: false,
      start_ts: 1779849090,
      manifest_digest: "sha256:510e",
      is_manifest_list: true,
      size: null,
      last_modified: "Wed, 27 May 2026 02:31:30 -0000",
      is_sparse: false,
      child_manifest_count: 4,
      present_child_count: 4,
      child_manifests_presence: { "sha256:child": true },
    },
    {
      name: "stream9-minimal",
      reversion: false,
      start_ts: 1779849147,
      manifest_digest: "sha256:9928",
      is_manifest_list: true,
      size: null,
      last_modified: "Wed, 27 May 2026 02:32:27 -0000",
      is_sparse: false,
      child_manifest_count: 4,
      present_child_count: 4,
    },
    {
      name: "old",
      reversion: false,
      start_ts: 1779175700,
      end_ts: 1779849090,
      expiration: "Wed, 27 May 2026 02:31:30 -0000",
      manifest_digest: "sha256:9432",
      is_manifest_list: false,
      size: 123,
      last_modified: "Tue, 19 May 2026 07:28:20 -0000",
      is_sparse: false,
    },
    {
      name: "sparse",
      reversion: true,
      start_ts: 1779175700,
      manifest_digest: "sha256:abcd",
      is_manifest_list: false,
      size: 123,
      last_modified: "Tue, 19 May 2026 07:28:20 -0000",
      is_sparse: true,
    },
  ],
};

describe("Quay helpers", () => {
  it("parses repository refs and builds API paths", () => {
    expect(parseRepositoryRef("centos/centos")).toEqual(ref);
    expect(ref).toEqual({ namespace: "centos", name: "centos", ref: "centos/centos" });
    expect(tagsPath(ref, { limit: 3, page: 2, specificTag: "9", onlyActiveTags: true })).toBe("/repository/centos/centos/tag/?limit=3&page=2&specificTag=9&onlyActiveTags=true");
    expect(tagSubjectId(ref.ref, "latest")).toBe("quay.tag:centos/centos:latest");
    expect(parseTagId("quay.tag:centos/centos:latest", "fallback")).toEqual({ repositoryRef: "centos/centos", tag: "latest" });
    expect(parseTagId("latest", ref.ref)).toEqual({ repositoryRef: ref.ref, tag: "latest" });
    expect(parseLimit("1000")).toBe(1000);
    expect(parseBool("yes", false)).toBe(true);
  });
});

describe("Quay tag mapping", () => {
  it("maps repository tags to subjects", () => {
    const tags = tagsFromResponse(ref, response);
    const latest = tags[0]!;

    expect(latest.latest).toBe(true);
    expect(nativeStatus(latest)).toBe("latest");
    expect(statusFromTag(latest)).toBe("done");

    const subject = subjectFromTag(config, latest);
    expect(subject.id).toBe("quay.tag:centos/centos:latest");
    expect(subject.kind).toBe("quay.tag");
    expect(subject.created_at).toBe("2026-05-27T02:31:30.000Z");
    expect(subject.updated_at).toBe("2026-05-27T02:31:30.000Z");
    expect(subject.custom?.manifest_digest).toBe("sha256:510e");
  });

  it("maps manifest-list, sparse, and expired statuses", () => {
    const tags = tagsFromResponse(ref, response);
    expect(nativeStatus(tags[1]!)).toBe("manifest-list");
    expect(statusFromTag(tags[1]!)).toBe("done");
    expect(nativeStatus(tags[2]!)).toBe("expired");
    expect(statusFromTag(tags[2]!)).toBe("cancelled");
    expect(nativeStatus(tags[3]!)).toBe("sparse");
    expect(statusFromTag(tags[3]!)).toBe("blocked");
  });

  it("filters by env and list parameters", () => {
    const tags = tagsFromResponse(ref, response);
    expect(tags.filter((tag) => matchesFilters({ ...config, tag: "latest" }, tag, {}))).toHaveLength(1);
    expect(tags.filter((tag) => matchesFilters({ ...config, query: "sha256:9928" }, tag, {}))).toHaveLength(1);
    expect(tags.filter((tag) => matchesFilters(config, tag, { status: ["blocked"] }))).toHaveLength(1);
    expect(tags.filter((tag) => matchesFilters(config, tag, { labels_all: ["centos", "centos"] }))).toHaveLength(4);
  });

  it("labels metadata and parses timestamps", () => {
    const latest = tagsFromResponse(ref, response)[0]!;
    expect(labelsFromTag(ref, latest)).toEqual(["centos", "latest", "sha256:510e", "manifest-list", "children:4"]);
    expect(toIsoFromSeconds(1779849090)).toBe("2026-05-27T02:31:30.000Z");
    expect(toIsoFromHttpDate("Wed, 27 May 2026 02:31:30 -0000")).toBe("2026-05-27T02:31:30.000Z");
  });
});
