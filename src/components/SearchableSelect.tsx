import React, { useState, useRef, useEffect, useMemo } from 'react';
import { ChevronDown, Search, Check, X } from 'lucide-react';
import { cn } from '../lib/utils';

export interface SearchableSelectOption {
  value: string;
  label: string;
  group?: string;
}

interface SearchableSelectProps {
  label: string;
  required?: boolean;
  value: string;
  onChange: (value: string) => void;
  options: SearchableSelectOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  className?: string;
  labelBgClassName?: string;
  disabled?: boolean;
}

export const SearchableSelect: React.FC<SearchableSelectProps> = ({
  label,
  required = false,
  value,
  onChange,
  options,
  placeholder = 'Select an option',
  searchPlaceholder = 'Search...',
  emptyText = 'No options found',
  className,
  labelBgClassName = 'bg-slate-50',
  disabled = false,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [isMounted, setIsMounted] = useState(false);
  const [openDirection, setOpenDirection] = useState<'down' | 'up'>('down');
  const [searchTerm, setSearchTerm] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const showSearch = options.length > 5;

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    if (!showSearch) return options;
    const q = searchTerm.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.group && opt.group.toLowerCase().includes(q))
    );
  }, [options, searchTerm, showSearch]);

  const closeDropdown = () => {
    setIsOpen(false);
    setSearchTerm('');
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      setIsMounted(false);
    }, 150);
  };

  const openDropdown = () => {
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);

    // Always open downward unless viewport bottom space is critically small AND top space is larger
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      if (spaceBelow < 160 && spaceAbove > spaceBelow + 80) {
        setOpenDirection('up');
      } else {
        setOpenDirection('down');
      }
    } else {
      setOpenDirection('down');
    }

    setSearchTerm('');
    setIsMounted(true);
    requestAnimationFrame(() => {
      setIsOpen(true);
    });
  };

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        closeDropdown();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeDropdown();
        triggerRef.current?.focus();
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
      let focusTimer: number | undefined;
      if (showSearch) {
        focusTimer = window.setTimeout(() => {
          searchInputRef.current?.focus({ preventScroll: true });
        }, 40);
      }
      return () => {
        if (focusTimer !== undefined) window.clearTimeout(focusTimer);
        document.removeEventListener('mousedown', handleClickOutside);
        document.removeEventListener('keydown', handleKeyDown);
      };
    }

    return undefined;
  }, [isOpen, showSearch]);

  const handleToggle = () => {
    if (disabled) return;
    if (isOpen) {
      closeDropdown();
    } else {
      openDropdown();
    }
  };

  const handleSelect = (optValue: string) => {
    onChange(optValue);
    closeDropdown();
  };

  return (
    <div ref={containerRef} className={cn('relative pt-2', className)}>
      {/* Floating / Notched Uppercase Label */}
      <span
        className={cn(
          'absolute top-0 left-3 z-10 px-1.5 text-[10px] font-black uppercase tracking-wider leading-none transition-colors duration-150 pointer-events-none',
          labelBgClassName,
          isOpen ? 'text-emerald-700' : 'text-slate-500'
        )}
      >
        {label} {required && <span className="text-rose-500">*</span>}
      </span>

      {/* Trigger Box */}
      <button
        ref={triggerRef}
        type="button"
        onClick={handleToggle}
        disabled={disabled}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        className={cn(
          'w-full px-4 py-3 bg-white border rounded-xl flex items-center justify-between gap-2 text-left transition-colors duration-150 focus:outline-none',
          isOpen
            ? 'border-emerald-500 ring-2 ring-emerald-500/15'
            : 'border-slate-300 hover:border-slate-400',
          disabled && 'opacity-50 cursor-not-allowed'
        )}
      >
        <span
          className={cn(
            'text-sm font-bold truncate',
            selectedOption ? 'text-slate-900' : 'text-slate-400 font-medium'
          )}
        >
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={cn(
            'w-4 h-4 shrink-0 text-slate-500 transition-transform duration-150 ease-out',
            isOpen && 'rotate-180 text-emerald-600'
          )}
        />
      </button>

      {/* Dropdown Panel (opens downward by default, flips upward only if screen bottom forces it) */}
      {isMounted && (
        <div
          role="listbox"
          className={cn(
            'absolute left-0 right-0 z-50 bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden transition-all duration-150 ease-out origin-top will-change-transform',
            openDirection === 'down' ? 'top-full mt-1.5 origin-top' : 'bottom-full mb-1.5 origin-bottom',
            isOpen
              ? 'opacity-100 translate-y-0 scale-100 pointer-events-auto'
              : openDirection === 'down'
              ? 'opacity-0 -translate-y-1 scale-[0.99] pointer-events-none'
              : 'opacity-0 translate-y-1 scale-[0.99] pointer-events-none'
          )}
        >
          {/* Sticky Search Bar at Top (only when more than 5 options) */}
          {showSearch && (
            <div className="p-2 bg-white border-b border-slate-100 sticky top-0 z-10">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder={searchPlaceholder}
                  className="w-full pl-9 pr-8 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-emerald-500 transition-colors"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchTerm('');
                      searchInputRef.current?.focus({ preventScroll: true });
                    }}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Smooth Scrollable Options List */}
          <div className="max-h-60 overflow-y-auto overscroll-contain touch-pan-y divide-y divide-slate-100">
            {filteredOptions.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs font-bold text-slate-400">
                {emptyText}
              </div>
            ) : (
              filteredOptions.map((opt, idx) => {
                const isSelected = opt.value === value;
                const prevGroup = idx > 0 ? filteredOptions[idx - 1].group : undefined;
                const showGroupHeader = opt.group && opt.group !== prevGroup;

                return (
                  <React.Fragment key={opt.value}>
                    {showGroupHeader && (
                      <div className="px-4 py-1.5 bg-slate-50 text-[10px] font-black uppercase tracking-wider text-slate-400">
                        {opt.group}
                      </div>
                    )}
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => handleSelect(opt.value)}
                      className={cn(
                        'w-full px-4 py-3 text-left text-sm font-bold flex items-center justify-between gap-2 transition-colors active:bg-emerald-100/70',
                        isSelected
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'text-slate-800 hover:bg-slate-50'
                      )}
                    >
                      <span className="truncate">{opt.label}</span>
                      {isSelected && <Check className="w-4 h-4 shrink-0 text-emerald-600" />}
                    </button>
                  </React.Fragment>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
