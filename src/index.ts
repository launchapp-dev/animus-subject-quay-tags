import { definePlugin, PluginKind, type Subject, type SubjectBackend, type SubjectListParams, type SubjectStatus } from "@launchapp-dev/animus-plugin-sdk";

const NAME = "animus-subject-quay-tags";
const VERSION = "0.1.0";
const SUBJECT_KIND = "quay.tag";

interface Config {
  apiUrl: string;
  repository: string;
  parsedRepository: QuayRepositoryRef;
  tag?: string;
  query?: string;
  limit: number;
  onlyActiveTags: boolean;
}

interface QuayRepositoryRef {
  namespace: string;
  name: string;
  ref: string;
}

interface QuayTag {
  name: string;
  reversion?: boolean;
  start_ts?: number;
  end_ts?: number;
  expiration?: string;
  manifest_digest?: string;
  is_manifest_list?: boolean;
  size?: number | null;
  last_modified?: string;
  is_sparse?: boolean;
  child_manifest_count?: number;
  present_child_count?: number;
  child_manifests_presence?: Record<string, boolean>;
  latest?: boolean;
}

interface QuayTagsResponse {
  tags?: QuayTag[];
  page?: number;
  has_additional?: boolean;
}

interface ListResult {
  tags: QuayTag[];
  next_cursor: string | null;
}

function optionalEnv(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw === "" ? undefined : raw;
}

function normalizeBaseUrl(raw: string | undefined, fallback: string): string {
  return (raw ?? fallback).replace(/\/+$/, "");
}

function parseRepositoryRef(raw: string): QuayRepositoryRef {
  const normalized = raw.replace(/^quay\.io\//, "");
  const parts = normalized.split("/").map((part) => part.trim()).filter(Boolean);
  if (parts.length !== 2) throw new Error("QUAY_REPOSITORY must be namespace/repository or quay.io/namespace/repository");
  const [namespace, name] = parts;
  if (!namespace || !name) throw new Error("QUAY_REPOSITORY must be namespace/repository or quay.io/namespace/repository");
  return { namespace, name, ref: `${namespace}/${name}` };
}

function parseLimit(raw: string | undefined): number {
  const value = Number(raw ?? "100");
  if (!Number.isInteger(value) || value < 1 || value > 1000) throw new Error("QUAY_LIMIT must be an integer from 1 to 1000");
  return value;
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (!raw) return fallback;
  if (["1", "true", "yes"].includes(raw.toLowerCase())) return true;
  if (["0", "false", "no"].includes(raw.toLowerCase())) return false;
  throw new Error("QUAY_ONLY_ACTIVE_TAGS must be true or false");
}

function readConfig(): Config {
  const repository = optionalEnv("QUAY_REPOSITORY");
  if (!repository) throw new Error("QUAY_REPOSITORY is required");
  return {
    apiUrl: normalizeBaseUrl(optionalEnv("QUAY_API_URL"), "https://quay.io/api/v1"),
    repository,
    parsedRepository: parseRepositoryRef(repository),
    tag: optionalEnv("QUAY_TAG"),
    query: optionalEnv("QUAY_QUERY"),
    limit: parseLimit(optionalEnv("QUAY_LIMIT")),
    onlyActiveTags: parseBool(optionalEnv("QUAY_ONLY_ACTIVE_TAGS"), true),
  };
}

function encodeRepositoryPath(ref: QuayRepositoryRef): string {
  return `${encodeURIComponent(ref.namespace)}/${encodeURIComponent(ref.name)}`;
}

function tagsPath(ref: QuayRepositoryRef, options: { limit?: number; page?: number; specificTag?: string; onlyActiveTags?: boolean } = {}): string {
  const params = new URLSearchParams();
  params.set("limit", String(options.limit ?? 100));
  params.set("page", String(options.page ?? 1));
  if (options.specificTag) params.set("specificTag", options.specificTag);
  if (options.onlyActiveTags !== undefined) params.set("onlyActiveTags", String(options.onlyActiveTags));
  return `/repository/${encodeRepositoryPath(ref)}/tag/?${params.toString()}`;
}

function tagSubjectId(repositoryRef: string, tagName: string): string {
  return `${SUBJECT_KIND}:${repositoryRef}:${tagName}`;
}

function parseTagId(id: string, fallbackRepositoryRef: string): { repositoryRef: string; tag: string } {
  if (!id.startsWith(`${SUBJECT_KIND}:`)) {
    if (id.trim()) return { repositoryRef: fallbackRepositoryRef, tag: id.trim() };
    throw new Error(`expected id '${SUBJECT_KIND}:<namespace/repository>:<tag>', got '${id}'`);
  }
  const rest = id.slice(`${SUBJECT_KIND}:`.length);
  const split = rest.lastIndexOf(":");
  if (split < 1 || split === rest.length - 1) throw new Error(`expected id '${SUBJECT_KIND}:<namespace/repository>:<tag>', got '${id}'`);
  return { repositoryRef: rest.slice(0, split), tag: rest.slice(split + 1) };
}

function toIsoFromSeconds(value: number | null | undefined): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return new Date(value * 1000).toISOString();
}

function toIsoFromHttpDate(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const normalized = value.replace(/ -0000$/, " GMT");
  const millis = Date.parse(normalized);
  return Number.isFinite(millis) ? new Date(millis).toISOString() : undefined;
}

function tagsFromResponse(_ref: QuayRepositoryRef, response: QuayTagsResponse): QuayTag[] {
  const latestName = response.tags?.[0]?.name;
  return (response.tags ?? []).map((tag) => ({ ...tag, latest: tag.name === latestName }));
}

function nativeStatus(item: QuayTag): string {
  if (item.end_ts || item.expiration) return "expired";
  if (item.is_sparse) return "sparse";
  if (item.name === "latest" || item.latest) return "latest";
  if (item.is_manifest_list) return "manifest-list";
  return "active";
}

function statusFromTag(item: QuayTag): SubjectStatus {
  const status = nativeStatus(item);
  if (status === "expired") return "cancelled";
  if (status === "sparse") return "blocked";
  return "done";
}

function priorityFromTag(item: QuayTag): number | undefined {
  const status = nativeStatus(item);
  if (status === "expired") return 1;
  if (status === "sparse") return 2;
  if (status === "latest") return 5;
  if (status === "manifest-list" || status === "active") return 4;
  return undefined;
}

function labelsFromTag(ref: QuayRepositoryRef, item: QuayTag): string[] {
  const labels = new Set<string>([ref.namespace, ref.name, item.name, nativeStatus(item)]);
  if (item.manifest_digest) labels.add(item.manifest_digest);
  if (item.is_manifest_list) labels.add("manifest-list");
  if (item.is_sparse) labels.add("sparse");
  if (item.reversion) labels.add("reversion");
  if (typeof item.child_manifest_count === "number") labels.add(`children:${item.child_manifest_count}`);
  return [...labels];
}

function quayUrl(ref: QuayRepositoryRef, tag: string): string {
  return `https://quay.io/repository/${encodeURIComponent(ref.namespace)}/${encodeURIComponent(ref.name)}?tab=tags&tag=${encodeURIComponent(tag)}`;
}

function subjectFromTag(config: Config, item: QuayTag, fetchedAt = new Date().toISOString()): Subject {
  const ref = config.parsedRepository;
  const timestamp = toIsoFromHttpDate(item.last_modified) ?? toIsoFromSeconds(item.start_ts) ?? fetchedAt;
  return {
    id: tagSubjectId(ref.ref, item.name),
    kind: SUBJECT_KIND,
    title: `Quay tag ${ref.ref}:${item.name}`,
    description: `Quay container image tag metadata for ${ref.ref}:${item.name}`,
    status: statusFromTag(item),
    created_at: toIsoFromSeconds(item.start_ts) ?? timestamp,
    updated_at: timestamp,
    labels: labelsFromTag(ref, item),
    assignee: undefined,
    url: quayUrl(ref, item.name),
    native_status: nativeStatus(item),
    priority: priorityFromTag(item),
    custom: {
      repository_ref: ref.ref,
      namespace: ref.namespace,
      repository: ref.name,
      tag: item.name,
      latest: Boolean(item.latest),
      reversion: Boolean(item.reversion),
      start_ts: item.start_ts,
      end_ts: item.end_ts,
      expiration: item.expiration,
      manifest_digest: item.manifest_digest,
      is_manifest_list: Boolean(item.is_manifest_list),
      size: item.size,
      last_modified: item.last_modified,
      is_sparse: Boolean(item.is_sparse),
      child_manifest_count: item.child_manifest_count,
      present_child_count: item.present_child_count,
      child_manifests_presence: item.child_manifests_presence ?? {},
    },
  };
}

function matchesFilters(config: Config, item: QuayTag, params: SubjectListParams): boolean {
  const subject = subjectFromTag(config, item);
  if (config.tag && item.name !== config.tag) return false;
  if (config.query) {
    const needle = config.query.toLowerCase();
    const haystack = `${subject.title} ${subject.description ?? ""} ${(subject.labels ?? []).join(" ")}`.toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  if (params.status && params.status.length > 0 && !params.status.includes(subject.status)) return false;
  if (params.assignee && params.assignee.length > 0 && (!subject.assignee || !params.assignee.includes(subject.assignee))) return false;
  const labels = new Set(subject.labels ?? []);
  if (params.labels_all && !params.labels_all.every((label) => labels.has(label))) return false;
  if (params.labels_any && params.labels_any.length > 0 && !params.labels_any.some((label) => labels.has(label))) return false;
  if (params.updated_since && new Date(subject.updated_at) < new Date(params.updated_since)) return false;
  return true;
}

class QuayTagsClient {
  constructor(private readonly config: Config) {}

  async requestJson<T>(path: string): Promise<T> {
    const headers = new Headers();
    headers.set("Accept", "application/json");
    headers.set("User-Agent", `${NAME}/${VERSION} (https://github.com/launchapp-dev/${NAME})`);
    const response = await fetch(`${this.config.apiUrl}${path}`, { headers });
    const text = await response.text();
    if (!response.ok) throw new Error(`Quay API ${response.status} ${response.statusText}: ${text.slice(0, 500)}`);
    return JSON.parse(text) as T;
  }

  async list(page?: number): Promise<ListResult> {
    const response = await this.requestJson<QuayTagsResponse>(tagsPath(this.config.parsedRepository, { limit: this.config.limit, page, onlyActiveTags: this.config.onlyActiveTags }));
    return { tags: tagsFromResponse(this.config.parsedRepository, response), next_cursor: response.has_additional ? String((response.page ?? page ?? 1) + 1) : null };
  }

  async get(ref: QuayRepositoryRef, tagName: string): Promise<QuayTag> {
    const response = await this.requestJson<QuayTagsResponse>(tagsPath(ref, { limit: this.config.limit, specificTag: tagName, onlyActiveTags: this.config.onlyActiveTags }));
    const tag = tagsFromResponse(ref, response).find((candidate) => candidate.name === tagName);
    if (!tag) throw new Error(`Quay tag not found: ${ref.ref}:${tagName}`);
    return tag;
  }
}

function buildBackend(): SubjectBackend {
  let cached: { client: QuayTagsClient; config: Config } | null = null;
  const runtime = (): { client: QuayTagsClient; config: Config } => {
    if (!cached) {
      const config = readConfig();
      cached = { client: new QuayTagsClient(config), config };
    }
    return cached;
  };
  return {
    async list(params) {
      const { client, config } = runtime();
      const page = params.cursor && /^\d+$/.test(params.cursor) ? Number(params.cursor) : undefined;
      const result = await client.list(page);
      return {
        subjects: result.tags.filter((tag) => matchesFilters(config, tag, params)).map((tag) => subjectFromTag(config, tag)),
        next_cursor: result.next_cursor,
        fetched_at: new Date().toISOString(),
      };
    },
    async get(params) {
      const { client, config } = runtime();
      const parsed = parseTagId(params.id, config.parsedRepository.ref);
      return subjectFromTag(config, await client.get(parseRepositoryRef(parsed.repositoryRef), parsed.tag));
    },
    schema() {
      return {
        kinds: [SUBJECT_KIND],
        status_values: ["ready", "in-progress", "blocked", "done", "cancelled"],
        supports_watch: false,
        supports_create: false,
        supports_pagination: true,
        native_status_values: ["active", "latest", "manifest-list", "sparse", "expired"],
        status_dispatch_hints: [
          { native_status: "active", status: "done" },
          { native_status: "latest", status: "done" },
          { native_status: "manifest-list", status: "done" },
          { native_status: "sparse", status: "blocked" },
          { native_status: "expired", status: "cancelled" },
        ],
        custom_fields: ["repository_ref", "namespace", "repository", "tag", "latest", "reversion", "start_ts", "end_ts", "expiration", "manifest_digest", "is_manifest_list", "size", "last_modified", "is_sparse", "child_manifest_count", "present_child_count", "child_manifests_presence"],
      };
    },
    async health() {
      try {
        const { client } = runtime();
        await client.list();
        return { status: "healthy", uptime_ms: null, memory_usage_bytes: null, last_error: null };
      } catch (err) {
        return { status: "unhealthy", uptime_ms: null, memory_usage_bytes: null, last_error: String(err) };
      }
    },
  };
}

export { QuayTagsClient, labelsFromTag, matchesFilters, nativeStatus, parseBool, parseLimit, parseRepositoryRef, parseTagId, priorityFromTag, statusFromTag, subjectFromTag, tagSubjectId, tagsFromResponse, tagsPath, toIsoFromHttpDate, toIsoFromSeconds };

const plugin = definePlugin({
  kind: PluginKind.SubjectBackend,
  name: NAME,
  version: VERSION,
  description: "Quay repository tags subject backend plugin for Animus",
  subject_kinds: [SUBJECT_KIND],
  env_required: [
    { name: "QUAY_REPOSITORY", description: "Quay repository, shaped as namespace/repository or quay.io/namespace/repository.", required: true },
    { name: "QUAY_API_URL", description: "Optional Quay API base URL. Defaults to https://quay.io/api/v1.", required: false },
    { name: "QUAY_TAG", description: "Optional local tag filter.", required: false },
    { name: "QUAY_QUERY", description: "Optional local text query applied to list calls.", required: false },
    { name: "QUAY_LIMIT", description: "Optional list page size from 1 to 1000. Defaults to 100.", required: false },
    { name: "QUAY_ONLY_ACTIVE_TAGS", description: "Optional boolean to request only active tags. Defaults to true.", required: false },
  ],
  impl: buildBackend(),
});

function isDirectRun(): boolean {
  const entry = process.argv[1] ?? "";
  return entry.endsWith("index.cjs") || entry.endsWith("index.js") || entry.endsWith(NAME);
}

if (isDirectRun()) {
  plugin.run().catch((err) => {
    process.stderr.write(`[${NAME}] fatal: ${String(err)}\n`);
    process.exit(1);
  });
}
