import { createContext, useContext, useState, useEffect } from 'react';
import api, { setAuthToken } from '../services/api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);

  // Verify active HttpOnly cookie session on mount (no JWT stored in localStorage)
  useEffect(() => {
    const clearSession = () => {
      localStorage.removeItem('bb_user');
      setAuthToken(null);
      setUser(null);
      setToken(null);
    };
    window.addEventListener('bb:session-expired', clearSession);

    const initAuth = async () => {
      // Remove any legacy persisted JWT from earlier builds
      localStorage.removeItem('bb_user');
      try {
        const res = await api.get('/auth/me');
        if (res.data?.success && res.data?.data?.user) {
          setUser(res.data.data.user);
        }
      } catch {
        clearSession();
      } finally {
        setLoading(false);
      }
    };

    initAuth();
    return () => window.removeEventListener('bb:session-expired', clearSession);
  }, []);

  const login = async (email, password) => {
    const res = await api.post('/auth/login', { email, password });
    if (res.data?.success) {
      const { token: jwtToken, data } = res.data;
      const userData = data.user;
      setAuthToken(jwtToken);
      setUser(userData);
      setToken(jwtToken);
      return { success: true, user: userData };
    }
    return { success: false, message: res.data?.message || 'Login failed' };
  };

  const register = async (userData) => {
    const res = await api.post('/auth/register', userData);
    if (res.data?.success) {
      const { token: jwtToken, data } = res.data;
      const registeredUser = data.user;
      setAuthToken(jwtToken);
      setUser(registeredUser);
      setToken(jwtToken);
      return { success: true, user: registeredUser };
    }
    return { success: false, message: res.data?.message || 'Registration failed' };
  };

  const logout = async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      // Ignore network errors on logout
    } finally {
      setAuthToken(null);
      setUser(null);
      setToken(null);
      localStorage.removeItem('bb_user');
    }
  };

  const updateProfile = (updatedUser) => {
    setUser(updatedUser);
  };

  const isAdmin = () => user?.role === 'admin';
  const isOperator = () => user?.role === 'operator';
  const isCustomer = () => user?.role === 'customer';
  const isAuthenticated = () => !!user;

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        loading,
        login,
        register,
        logout,
        updateProfile,
        isAdmin,
        isOperator,
        isCustomer,
        isAuthenticated,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
