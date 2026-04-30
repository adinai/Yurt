interface ApiErrorResponse {
    detail?: string;
    message?: string;
    [key: string]: unknown;
}
declare const API_ENDPOINTS: {
    readonly HEALTH: "/api/health/";
};
type ApiEndpoint = (typeof API_ENDPOINTS)[keyof typeof API_ENDPOINTS];

export { API_ENDPOINTS, type ApiEndpoint, type ApiErrorResponse };
