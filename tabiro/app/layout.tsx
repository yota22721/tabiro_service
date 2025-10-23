export const metadata = { title: 'Tabiro' }

import './globals.css'
import { Zen_Maru_Gothic } from 'next/font/google'
import React from 'react'

const zenMaru = Zen_Maru_Gothic({ subsets: ['latin'], weight: ['400','500','700'], variable: '--font-rounded-jp' })

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body className={`${zenMaru.variable} font-sans bg-[#F7F7F7] text-stone-900`}>
        {children}
      </body>
    </html>
  )
}
