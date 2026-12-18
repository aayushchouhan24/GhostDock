import { createContext, useContext } from 'react'

export type Me = {
  id: string
  login: string
  name: string
  email: string
  avatar: string
  role: 'admin' | 'user'
  status: 'pending' | 'active' | 'disabled'
}

export type AccountTab = 'profile' | 'keys' | 'devices'

export const MeContext = createContext<Me | null>(null)
export const AccountContext = createContext<(tab: AccountTab) => void>(() => {})

export const useMe = () => useContext(MeContext)
export const useOpenAccount = () => useContext(AccountContext)
export const useIsAdmin = () => useContext(MeContext)?.role === 'admin'
