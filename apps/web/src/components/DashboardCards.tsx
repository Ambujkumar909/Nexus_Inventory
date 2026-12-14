
import React from 'react';

interface MetricCardProps {
  title: string;
  value: string | number;
  icon: React.ElementType;
  trend?: string;
  trendUp?: boolean;
}

export const MetricCard: React.FC<MetricCardProps> = ({ title, value, icon: Icon, trend, trendUp }) => {
  return (
    <div className="bg-white p-4 md:p-6 rounded-2xl border border-[#EAE3D5] shadow-sm flex flex-col justify-between hover:shadow-md transition-shadow min-h-[144px] md:min-h-0">
      <div className="flex justify-between items-start mb-4">
        <div className="p-2.5 md:p-3 rounded-xl bg-[#F9F6F0] text-[#2C2C2C]">
          <Icon className="w-5 h-5 md:w-6 md:h-6" />
        </div>
        {trend && (
          <span className={`text-[10px] md:text-xs font-medium px-2 py-1 rounded-full ${trendUp ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'}`}>
            {trend}
          </span>
        )}
      </div>
      <div>
        <p className="text-xs md:text-sm font-medium text-slate-500 mb-1">{title}</p>
        <h3 className="text-2xl md:text-3xl font-bold text-slate-900 leading-none">{value}</h3>
      </div>
    </div>
  );
};
