export { API_ENDPOINTS, ApiEndpoint, ApiErrorResponse } from './api.js';

interface HealthResponse {
    status: string;
    message: string;
}

export type { HealthResponse };
