// Which product the sign-in page is for. /lane/login wraps the same page in
// 'lane' (its mark, its accent, its app as the place to land); everything else is CLOZR.
'use client';

import { createContext, useContext } from 'react';

export type LoginBrand = 'clozr' | 'lane';
export const LoginBrandContext = createContext<LoginBrand>('clozr');
export const useLoginBrand = () => useContext(LoginBrandContext);
