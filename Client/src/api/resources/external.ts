import { apiGet } from '../client';
import type { ApiDockerHubRepo, ApiGithubRepo } from '../types';

/** The Home dashboard's Docker Hub / GitHub widgets, fetched through the server
 * (Server/app/api/routers/external.py) rather than straight from the browser: Docker Hub sends
 * no CORS header, and the server folds GitHub's "no release yet" 404 into a latest-tag
 * fallback. Cached server-side for a few minutes. */
export const getDockerHubRepo = (namespace: string, repository: string) =>
  apiGet<ApiDockerHubRepo>(`/external/dockerhub/${encodeURIComponent(namespace)}/${encodeURIComponent(repository)}`);

export const getGithubRepo = (owner: string, repo: string) =>
  apiGet<ApiGithubRepo>(`/external/github/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
