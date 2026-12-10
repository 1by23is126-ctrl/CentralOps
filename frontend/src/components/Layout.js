import React, { useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import Sidebar from './Sidebar';
import Navbar from './Navbar';
import AIAssistantWidget from './AIAssistantWidget';
import { MOTION_DURATION, MOTION_EASE } from '../lib/motion';

const Layout = () => {
  const location = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const isAIHub = location.pathname === '/ai-assistant';

  return (
    <div className="flex h-screen app-bg overflow-hidden">
      <Sidebar isOpen={mobileMenuOpen} onClose={() => setMobileMenuOpen(false)} />

      <div className="flex-1 lg:ml-60 flex flex-col min-w-0 overflow-hidden relative">
        <Navbar onMenuClick={() => setMobileMenuOpen(true)} />

        <main
          className={`flex-1 ${
            isAIHub
              ? 'overflow-hidden flex flex-col px-3 py-3 sm:px-5 sm:py-3.5 lg:px-6'
              : 'overflow-y-auto px-4 py-4 sm:px-5 sm:py-5 lg:px-6'
          }`}
        >
          <div
            className={
              isAIHub
                ? 'w-full max-w-[1440px] mx-auto flex-1 min-h-0 flex flex-col'
                : 'max-w-7xl mx-auto'
            }
          >
            <motion.div
              key={location.pathname}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: MOTION_DURATION.base, ease: MOTION_EASE }}
              className={isAIHub ? 'flex-1 min-h-0 flex flex-col' : undefined}
            >
              <Outlet />
            </motion.div>
          </div>
        </main>
      </div>

      <AIAssistantWidget />
    </div>
  );
};

export default Layout;
