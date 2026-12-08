import axios from 'axios';

let inMemoryAuthToken = null;

export const setAuthToken = (token) => {
  inMemoryAuthToken = token || null;
};

const api = axios.create({
  baseURL: import.meta.env?.VITE_API_URL || 'http://localhost:5000/api',
  withCredentials: true, // Send HttpOnly session cookies with every request
  headers: {
    'Content-Type': 'application/json',
  },
});

// Request interceptor – attach in-memory JWT if present (cookie handles reloads)
api.interceptors.request.use(
  (config) => {
    if (inMemoryAuthToken) {
      config.headers.Authorization = `Bearer ${inMemoryAuthToken}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response interceptor – handle 401 globally
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const endpoint = error.config?.url || '';
    const isCredentialSubmission = /\/auth\/(login|register)$/.test(endpoint);
    if (error.response?.status === 401 && !isCredentialSubmission) {
      inMemoryAuthToken = null;
      if (typeof window !== 'undefined') {
        localStorage.removeItem('bb_user');
        window.dispatchEvent(new Event('bb:session-expired'));
      }
    }
    return Promise.reject(error);
  }
);

export default api;
