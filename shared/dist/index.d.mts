export { API_ENDPOINTS, ApiEndpoint, ApiErrorResponse } from './api.mjs';

interface HealthResponse {
    status: string;
    message: string;
}

export type { HealthResponse };
