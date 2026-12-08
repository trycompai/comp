'use client';

import { env } from '@/env.mjs';
import { organizationIdFromPath } from '@/lib/url-organization';

interface ApiCallOptions extends Omit<RequestInit, 'headers'> {
  organizationId?: string;
  headers?: Record<string, string>;
}

export interface ApiResponse<T = unknown> {
  data?: T;
  error?: string;
  status: number;
}

/**
 * Adds X-Organization-Id: the caller's organization, else one the caller put in
 * `headers`, else the organization in the page URL (see url-organization.ts).
 */
function withOrganizationHeader({
  headers,
  organizationId,
}: {
  headers: Record<string, string>;
  organizationId?: string;
}): Record<string, string> {
  if (organizationId) return { ...headers, 'X-Organization-Id': organizationId };
  const named = Object.keys(headers).some((key) => key.toLowerCase() === 'x-organization-id');
  const urlOrganizationId =
    typeof window === 'undefined' ? undefined : organizationIdFromPath(window.location.pathname);
  if (named || !urlOrganizationId) return headers;
  return { ...headers, 'X-Organization-Id': urlOrganizationId };
}

/**
 * API client for calling our internal NestJS API
 * Uses session cookies for authentication (via credentials: 'include')
 */
export class ApiClient {
  private baseUrl: string;

  constructor() {
    this.baseUrl = env.NEXT_PUBLIC_API_URL || 'http://localhost:3333';
  }

  async call<T = unknown>(
    endpoint: string,
    options: ApiCallOptions = {},
  ): Promise<ApiResponse<T>> {
    const { organizationId, headers: customHeaders, ...fetchOptions } = options;

    const headers = withOrganizationHeader({
      headers: { 'Content-Type': 'application/json', ...customHeaders },
      organizationId,
    });

    try {
      const response = await fetch(`${this.baseUrl}${endpoint}`, {
        credentials: 'include',
        ...fetchOptions,
        headers,
      });

      let data = null;

      if (response.status === 204) {
        data = null;
      } else {
        const text = await response.text();
        if (text) {
          try {
            data = JSON.parse(text);
          } catch {
            data = { message: text };
          }
        }
      }

      return {
        data: response.ok ? data : undefined,
        error: !response.ok
          ? data?.message || `HTTP ${response.status}: ${response.statusText}`
          : undefined,
        status: response.status,
      };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : 'Network error',
        status: 0,
      };
    }
  }

  /**
   * Raw request for non-JSON responses (e.g. PDF/markdown artifacts)
   */
  async raw(
    endpoint: string,
    options: ApiCallOptions = {},
  ): Promise<Response> {
    const { organizationId, headers: customHeaders, ...fetchOptions } = options;

    const headers = withOrganizationHeader({ headers: { ...customHeaders }, organizationId });

    return fetch(`${this.baseUrl}${endpoint}`, {
      credentials: 'include',
      ...fetchOptions,
      headers,
    });
  }

  async get<T = unknown>(endpoint: string, organizationId?: string): Promise<ApiResponse<T>> {
    return this.call<T>(endpoint, { method: 'GET', organizationId });
  }

  async post<T = unknown>(
    endpoint: string,
    body?: unknown,
    organizationId?: string,
  ): Promise<ApiResponse<T>> {
    return this.call<T>(endpoint, {
      method: 'POST',
      body: body ? JSON.stringify(body) : undefined,
      organizationId,
    });
  }

  async put<T = unknown>(
    endpoint: string,
    body?: unknown,
    organizationId?: string,
  ): Promise<ApiResponse<T>> {
    return this.call<T>(endpoint, {
      method: 'PUT',
      body: body ? JSON.stringify(body) : undefined,
      organizationId,
    });
  }

  async patch<T = unknown>(
    endpoint: string,
    body?: unknown,
    organizationId?: string,
  ): Promise<ApiResponse<T>> {
    return this.call<T>(endpoint, {
      method: 'PATCH',
      body: body ? JSON.stringify(body) : undefined,
      organizationId,
    });
  }

  async delete<T = unknown>(
    endpoint: string,
    organizationId?: string,
    body?: unknown,
  ): Promise<ApiResponse<T>> {
    return this.call<T>(endpoint, {
      method: 'DELETE',
      body: body ? JSON.stringify(body) : undefined,
      organizationId,
    });
  }
}

// Export singleton instance
export const apiClient = new ApiClient();

// Convenience functions
export const api = {
  get: <T = unknown>(endpoint: string, organizationId?: string) =>
    apiClient.get<T>(endpoint, organizationId),

  post: <T = unknown>(endpoint: string, body?: unknown, organizationId?: string) =>
    apiClient.post<T>(endpoint, body, organizationId),

  put: <T = unknown>(endpoint: string, body?: unknown, organizationId?: string) =>
    apiClient.put<T>(endpoint, body, organizationId),

  patch: <T = unknown>(endpoint: string, body?: unknown, organizationId?: string) =>
    apiClient.patch<T>(endpoint, body, organizationId),

  delete: <T = unknown>(endpoint: string, organizationId?: string, body?: unknown) =>
    apiClient.delete<T>(endpoint, organizationId, body),

  raw: (endpoint: string, options?: Omit<ApiCallOptions, 'organizationId'> & { organizationId?: string }) =>
    apiClient.raw(endpoint, options),
};
