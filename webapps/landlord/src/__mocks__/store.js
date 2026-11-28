import { createContext } from 'react';

// The real module exports the context that every screen reads the store from.
// Without it here, a component that calls useContext(StoreContext) throws under
// jest («Cannot read properties of undefined (reading '_context')»): the four
// ErrorBoundary tests failed on exactly that from the day the fallback began to
// read the organisation, and every run of this suite carried four red tests.
export const StoreContext = createContext({});
export function getStoreInstance() {
  return {
    user: { refreshTokens: jest.fn() }
  };
}
