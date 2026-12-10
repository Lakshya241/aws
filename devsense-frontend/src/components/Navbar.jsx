import { Link, useNavigate } from "react-router-dom";
import { motion as Motion } from "framer-motion";
import { LogOut, User } from "lucide-react";
import { useAuth } from "../context/AuthContext";

export default function Navbar() {
  const { isAuthenticated, user, logout } = useAuth();
  const navigate = useNavigate();

  const handleLogout = () => {
    logout();
    navigate("/login");
  };

  return (
    <nav className="fixed top-0 w-full z-50 backdrop-blur-xl bg-white/80 border-b border-indigo-200/70 shadow-sm">
      <div className="max-w-7xl mx-auto px-6 py-3.5 flex justify-between items-center">
        <Link to="/" className="flex items-center gap-2.5 group">
          <Motion.div
            className="w-9 h-9 bg-gradient-to-br from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 rounded-xl flex items-center justify-center font-bold text-slate-900 shadow-sm"
            whileHover={{ scale: 1.08 }}
            whileTap={{ scale: 0.95 }}
          >
            D
          </Motion.div>
          <span className="hidden sm:inline font-bold text-lg bg-gradient-to-r from-sky-700 via-indigo-700 to-purple-700 bg-clip-text text-transparent">
            DevSense
          </span>
        </Link>

        <div className="flex items-center gap-4">
          <Link
            to="/"
            className="text-slate-700 hover:text-slate-900 transition-colors text-sm font-medium"
          >
            Home
          </Link>

          {isAuthenticated ? (
            <>
              <Link
                to="/app"
                className="px-4 py-2 bg-gradient-to-r from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 text-slate-900 rounded-xl hover:shadow-md transition-all duration-300 text-sm font-semibold"
              >
                Dashboard
              </Link>
              <div className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-indigo-50 border border-indigo-200 text-slate-800 text-xs font-medium">
                <User className="w-3.5 h-3.5 text-indigo-600" />
                <span>{user?.name || user?.email}</span>
              </div>
              <button
                onClick={handleLogout}
                title="Sign Out"
                className="p-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-slate-800 transition cursor-pointer"
              >
                <LogOut className="w-4 h-4 text-rose-600" />
              </button>
            </>
          ) : (
            <>
              <Link
                to="/login"
                className="px-4 py-2 rounded-xl bg-sky-50 hover:bg-sky-100 border border-sky-200 text-slate-900 text-sm font-medium transition"
              >
                Login
              </Link>
              <Link
                to="/register"
                className="px-4 py-2 bg-gradient-to-r from-sky-200 via-indigo-200 to-purple-200 border border-indigo-300 text-slate-900 rounded-xl hover:shadow-md transition-all duration-300 text-sm font-semibold"
              >
                Register
              </Link>
            </>
          )}
        </div>
      </div>
    </nav>
  );
}
