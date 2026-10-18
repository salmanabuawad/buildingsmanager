import { useState, useEffect, useMemo } from 'react';
import { X, Loader2, Calendar } from 'lucide-react';
import { DistributionAudit, api, Asset, AssetType } from '../lib/api';
import { formatDateToDDMMYYYY, formatDateTimeToDDMMYYYYHHMM } from '../lib/dateUtils';
import { formatNumberToTwoDecimals } from '../lib/numberUtils';
import { useTranslation } from 'react-i18next';

// Shared-area fields compared with the configured tolerance instead of exact equality
const SHARED_AREA_FIELDS = ['business_distribution_area', 'shared_parking_area'];

interface DistributionHistoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  buildingNumber: number;
  taxRegion?: string; // Deprecated: kept for backward compatibility. Use isResident to determine action type.
  isResident?: boolean; // If true, filter for residence_distribution; if false, filter for business_distribution
  inline?: boolean; // If true, render as inline content without modal wrapper
}

export function DistributionHistoryModal({
  isOpen,
  onClose,
  buildingNumber,
  taxRegion,
  isResident,
  inline = false,
}: DistributionHistoryModalProps) {
  const { t } = useTranslation();
  const [isClosing, setIsClosing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<DistributionAudit[]>([]);
  const [selectedRecord, setSelectedRecord] = useState<DistributionAudit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [assetTypes, setAssetTypes] = useState<AssetType[]>([]);
  const [showUnchanged, setShowUnchanged] = useState(false);
  const [sharedAreaTolerance, setSharedAreaTolerance] = useState(1);

  useEffect(() => {
    if (isOpen) {
      setIsClosing(false);
      setSelectedRecord(null);
      loadHistory();
    }
  }, [isOpen, buildingNumber, isResident]);

  const loadHistory = async () => {
    setLoading(true);
    setError(null);
    try {
      // Determine action type based on isResident flag
      const actionType = isResident === true ? 'residence_distribution' : 
                        isResident === false ? 'business_distribution' : 
                        'distribute_shared'; // Show all distributions (legacy) if not specified
      
      const [assetTypesData, historyData, uiConfig] = await Promise.all([
        api.assetTypes.getAll(),
        api.distributionAudit.getByBuilding(buildingNumber, actionType),
        api.systemConfiguration.getUIConfig().catch(() => null)
      ]);

      setSharedAreaTolerance(uiConfig?.distribution_change_tolerance ?? 1);
      setHistory(historyData);
      setAssetTypes(assetTypesData);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת היסטוריית פיזור');
      console.error('Error loading distribution history:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleClose = () => {
    setIsClosing(true);
    setTimeout(() => {
      onClose();
      setIsClosing(false);
      setSelectedRecord(null);
    }, 300);
  };

  const handleRecordClick = (record: DistributionAudit) => {
    setSelectedRecord(record);
  };


  // Get asset type description
  const getAssetTypeDescription = (typeName: string | undefined): string => {
    if (!typeName) return '';
    
    // Try string comparison first (trimmed)
    const typeNameStr = String(typeName).trim();
    let assetType = assetTypes.find(at => {
      const atNameStr = String(at.name || '').trim();
      return atNameStr === typeNameStr;
    });
    
    // If not found, try numeric comparison
    if (!assetType) {
      const typeNameNum = parseInt(typeNameStr, 10);
      if (!isNaN(typeNameNum)) {
        assetType = assetTypes.find(at => {
          const atNameNum = parseInt(String(at.name || '').trim(), 10);
          return !isNaN(atNameNum) && atNameNum === typeNameNum;
        });
      }
    }
    
    return assetType?.description || typeName;
  };

  // Check if asset has any changes (used by isBeforeAfterAssetsSame)
  const hasAssetChanged = (beforeAsset: Asset | undefined, afterAsset: Asset | undefined): boolean => {
    if (!beforeAsset && !afterAsset) return false;
    if (!beforeAsset || !afterAsset) return true; // One exists but not the other

    const fieldsToCompare = [
      'main_asset_type', 'asset_size',
      'sub_asset_type_1', 'sub_asset_size_1',
      'sub_asset_type_2', 'sub_asset_size_2',
      'sub_asset_type_3', 'sub_asset_size_3',
      'sub_asset_type_4', 'sub_asset_size_4',
      'sub_asset_type_5', 'sub_asset_size_5',
      'sub_asset_type_6', 'sub_asset_size_6',
      'business_distribution_area',
      'shared_parking_area',
      'number_of_parking_units'
    ];

    return fieldsToCompare.some(field => isFieldChanged(beforeAsset, afterAsset, field));
  };

  // Field differs between before and after; shared-area fields count as changed only when the
  // difference reaches the configured tolerance (מדד רגישות לשינוי שטח משותף)
  const isFieldChanged = (beforeAsset: Asset, afterAsset: Asset, field: string): boolean => {
    const beforeValue = (beforeAsset as any)[field];
    const afterValue = (afterAsset as any)[field];
    if (SHARED_AREA_FIELDS.includes(field)) {
      const diff = Math.abs((Number(afterValue) || 0) - (Number(beforeValue) || 0));
      return diff > 0 && diff >= sharedAreaTolerance;
    }
    if (beforeValue == null && afterValue == null) return false;
    if (beforeValue == null || afterValue == null) return true;
    return beforeValue !== afterValue;
  };

  // True when before_data.assets and after_data.assets are effectively the same (no changes to show)
  const isBeforeAfterAssetsSame = (record: DistributionAudit): boolean => {
    // If we have no before_data snapshot, we can't compare → always show the record
    if (!record.before_data) return false;
    const beforeAssets = record.before_data?.assets ?? [];
    const afterAssets = record.after_data?.assets ?? [];
    if (beforeAssets.length !== afterAssets.length) return false;
    if (beforeAssets.length === 0) return true; // had before_data but no assets to compare -> hide
    const beforeMap = new Map<number, Asset>();
    beforeAssets.forEach((a: Asset) => beforeMap.set(a.asset_id, a));
    const afterMap = new Map<number, Asset>();
    afterAssets.forEach((a: Asset) => afterMap.set(a.asset_id, a));
    const allIds = Array.from(new Set([...beforeMap.keys(), ...afterMap.keys()]));
    for (const id of allIds) {
      if (hasAssetChanged(beforeMap.get(id), afterMap.get(id))) return false;
    }
    return true;
  };

  // Filter out records where before and after assets are identical (nothing to show)
  const displayHistory = useMemo(
    () => history.filter((record) => !isBeforeAfterAssetsSame(record)),
    [history, sharedAreaTolerance]
  );

  // Auto-open single record after history loads when only one record has changes
  useEffect(() => {
    if (!loading && displayHistory.length === 1 && !selectedRecord) {
      setSelectedRecord(displayHistory[0]);
    }
  }, [displayHistory, loading, selectedRecord]);

  // Check if a value changed between before and after
  const isValueChanged = (assetId: number, field: string): boolean => {
    if (!selectedRecord) return false;
    const beforeAssets = selectedRecord.before_data?.assets || [];
    const afterAssets = selectedRecord.after_data?.assets || [];
    const beforeAsset = beforeAssets.find((a: Asset) => a.asset_id === assetId);
    const afterAsset = afterAssets.find((a: Asset) => a.asset_id === assetId);
    if (!beforeAsset || !afterAsset) return false;
    return isFieldChanged(beforeAsset, afterAsset, field);
  };

  // Create row data with before and after rows for each asset
  const rowData = useMemo(() => {
    if (!selectedRecord) return [];
    
    const beforeAssets = selectedRecord.before_data?.assets || [];
    const afterAssets = selectedRecord.after_data?.assets || [];
    
    const beforeMap = new Map<number, Asset>();
    beforeAssets.forEach((asset: Asset) => {
      beforeMap.set(asset.asset_id, asset);
    });
    
    const afterMap = new Map<number, Asset>();
    afterAssets.forEach((asset: Asset) => {
      afterMap.set(asset.asset_id, asset);
    });
    
    // Get all unique asset IDs, sorted
    const allAssetIds = Array.from(new Set([
      ...Array.from(beforeMap.keys()),
      ...Array.from(afterMap.keys())
    ])).sort((a, b) => a - b);
    
    // Only assets that have changed, unless unchanged assets are shown too
    const changedAssetIds = showUnchanged ? allAssetIds : allAssetIds.filter(assetId => {
      const beforeAsset = beforeMap.get(assetId);
      const afterAsset = afterMap.get(assetId);
      return hasAssetChanged(beforeAsset, afterAsset);
    });
    
    // Create rows: for each changed asset, create two rows (before and after)
    const rows: any[] = [];
    changedAssetIds.forEach(assetId => {
      const beforeAsset = beforeMap.get(assetId);
      const afterAsset = afterMap.get(assetId);
      
      // Before row
      rows.push({
        asset_id: assetId,
        is_before_row: true,
        asset: beforeAsset,
      });
      
      // After row
      rows.push({
        asset_id: assetId,
        is_before_row: false,
        asset: afterAsset,
      });
    });
    
    return rows;
  }, [selectedRecord, showUnchanged, sharedAreaTolerance]);

  if (!isOpen) return null;

  const content = (
    <div className={`bg-white ${inline ? '' : 'rounded-xl shadow-2xl'} pt-2 sm:pt-3 px-4 sm:px-6 pb-4 sm:pb-6 ${inline ? '' : 'transition-all duration-300 border border-gray-100'} ${inline ? '' : isClosing ? 'opacity-0 scale-95' : 'opacity-100 scale-100'} ${inline ? 'w-full h-full' : 'max-w-[95vw] w-full max-h-[90vh]'} flex flex-col`} dir="rtl">
        {/* Header */}
        {!inline && (
        <div className="flex items-center justify-between mb-4 px-4 py-3 rounded-t-lg bg-teal-50 border-b border-teal-200">
          <h2 className="text-2xl font-bold text-gray-900">
            {selectedRecord ? (() => {
              const formattedDateTime = selectedRecord.created_at ? formatDateTimeToDDMMYYYYHHMM(selectedRecord.created_at) : '';
              return formattedDateTime ? `פרטי פיזור שטח משותף - ${formattedDateTime}` : `פרטי פיזור שטח משותף - ${selectedRecord.created_at ? formatDateToDDMMYYYY(selectedRecord.created_at) : ''}`;
            })() : `היסטוריית פיזור שטח משותף - מבנה ${buildingNumber} (${displayHistory.length})`}
          </h2>
          <button
            onClick={handleClose}
            className="text-gray-400 hover:text-gray-600 transition-colors p-1"
            aria-label="סגור"
          >
            <X className="h-6 w-6" />
          </button>
        </div>
        )}
        

        {/* Content: date tabs + checkbox stay put, only the table scrolls */}
        <div className="flex-1 min-h-0 flex flex-col px-4">
          {/* Date Tabs - Always Visible when history exists */}
          {displayHistory.length > 0 && (
            <div className="flex-shrink-0 flex items-center gap-1 border-b-2 border-gray-300 bg-gradient-to-b from-gray-50 to-gray-100 rounded-t-lg shadow-sm overflow-x-auto overflow-y-hidden mb-4">
              {displayHistory.map((record) => (
                <button
                  key={record.id}
                  type="button"
                  onClick={() => handleRecordClick(record)}
                  className={`flex items-center gap-2 px-4 py-2.5 text-sm font-semibold transition-all duration-200 rounded-t-lg flex-shrink-0 ${
                    selectedRecord && selectedRecord.id === record.id
                      ? 'text-teal-700 bg-white border-b-2 border-teal-600 shadow-md -mb-0.5'
                      : 'text-gray-600 hover:text-teal-600 hover:bg-white/50'
                  }`}
                >
                  <Calendar className="h-4 w-4 flex-shrink-0" />
                  <span className="flex-shrink-0 whitespace-nowrap">{record.created_at ? formatDateTimeToDDMMYYYYHHMM(record.created_at) : ''}</span>
                  {record.shared_area_size !== null && record.shared_area_size !== undefined && (
                    <>
                      <span className="text-gray-400 flex-shrink-0">•</span>
                      <span className="flex-shrink-0">{record.shared_area_size.toLocaleString('he-IL')}</span>
                    </>
                  )}
                  {!isResident && (record.after_data?.building?.shared_parking_area != null && record.after_data?.building?.shared_parking_area !== '') && (
                    <>
                      <span className="text-gray-400 flex-shrink-0">•</span>
                      <span className="flex-shrink-0">חניה: {Number(record.after_data.building.shared_parking_area).toLocaleString('he-IL')}</span>
                    </>
                  )}
                  {!isResident && record.overload_ratio != null && (
                    <>
                      <span className="text-gray-400 flex-shrink-0">•</span>
                      <span className="flex-shrink-0">{typeof record.overload_ratio === 'number' ? record.overload_ratio.toFixed(2) : record.overload_ratio}%</span>
                    </>
                  )}
                </button>
              ))}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-8 w-8 animate-spin text-teal-500" />
              <span className="mr-3 text-gray-600">טוען היסטוריה...</span>
            </div>
          ) : error ? (
            <div className="text-center py-12 text-red-600">{error}</div>
          ) : displayHistory.length === 0 ? (
            <div className="text-center py-12 text-gray-500">אין היסטוריית פיזור עבור מבנה זה</div>
          ) : selectedRecord ? (
            // Record Details View
            <div className="flex-1 min-h-0 flex flex-col">
                <div className="flex-1 min-h-0 flex flex-col">
                {/* Toggle: show only changed assets (default) or all assets of this record */}
                <label className="flex-shrink-0 flex items-center gap-2 mb-2 text-sm text-gray-700 cursor-pointer select-none w-fit">
                  <input
                    type="checkbox"
                    checked={showUnchanged}
                    onChange={(e) => setShowUnchanged(e.target.checked)}
                    className="h-4 w-4 cursor-pointer"
                  />
                  הצג גם נכסים שלא השתנו
                </label>
                <div className="flex-1 min-h-0 rounded-lg border border-gray-200 overflow-auto">
                  <table className="w-full border-collapse text-sm" dir="rtl">
                    <thead className="bg-gray-100 sticky top-0">
                      <tr>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('assetId')}</th>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">סטטוס</th>
                        {!isResident && <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">גודל שטח משותף</th>}
                        {!isResident && <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">שטח חניה משותף</th>}
                        {!isResident && <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">מספר יחידות חניה</th>}
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('mainAssetType')}</th>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('mainAssetSize')}</th>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('subAssetType1')}</th>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('subAssetSize1')}</th>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('subAssetType2')}</th>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('subAssetSize2')}</th>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('subAssetType3')}</th>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('subAssetSize3')}</th>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('subAssetType4')}</th>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('subAssetSize4')}</th>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('subAssetType5')}</th>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('subAssetSize5')}</th>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('subAssetType6')}</th>
                        <th className="border border-gray-300 px-2 py-1.5 text-right font-semibold text-xs">{t('subAssetSize6')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rowData.map((row, idx) => {
                        const asset = row.asset;
                        const isBefore = row.is_before_row;
                        const bgColor = isBefore ? '#fee2e2' : '#dcfce7';
                        const isSecondRow = !isBefore && idx > 0 && rowData[idx - 1].asset_id === row.asset_id;
                        
                        if (isSecondRow) {
                          // Second row (after) - skip asset_id cell because it's spanned from first row
                          return (
                            <tr key={`${row.asset_id}-after`} style={{ backgroundColor: bgColor }}>
                              <td className="border border-gray-300 px-2 py-1.5 text-right font-semibold">אחרי</td>
                              {!isResident && (
                                <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'business_distribution_area') ? 'font-bold italic' : ''}`}>
                                  {asset?.business_distribution_area != null && asset.business_distribution_area !== 0 ? formatNumberToTwoDecimals(asset.business_distribution_area, false) : ''}
                                </td>
                              )}
                              {!isResident && (
                                <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'shared_parking_area') ? 'font-bold italic' : ''}`}>
                                  {asset?.shared_parking_area != null && asset.shared_parking_area !== 0 ? formatNumberToTwoDecimals(asset.shared_parking_area, false) : ''}
                                </td>
                              )}
                              {!isResident && (
                                <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'number_of_parking_units') ? 'font-bold italic' : ''}`}>
                                  {asset?.number_of_parking_units != null && asset.number_of_parking_units !== 0 ? String(asset.number_of_parking_units) : ''}
                                </td>
                              )}
                              <td 
                                className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'main_asset_type') ? 'font-bold italic' : ''}`}
                                title={asset?.main_asset_type ? getAssetTypeDescription(asset.main_asset_type) : ''}
                              >
                                {asset?.main_asset_type || ''}
                              </td>
                              <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'asset_size') ? 'font-bold italic' : ''}`}>
                                {asset?.asset_size != null && asset.asset_size !== 0 ? formatNumberToTwoDecimals(asset.asset_size, false) : ''}
                              </td>
                              <td 
                                className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_type_1') ? 'font-bold italic' : ''}`}
                                title={asset?.sub_asset_type_1 ? getAssetTypeDescription(asset.sub_asset_type_1) : ''}
                              >
                                {asset?.sub_asset_type_1 || ''}
                              </td>
                              <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_size_1') ? 'font-bold italic' : ''}`}>
                                {asset?.sub_asset_size_1 != null && asset.sub_asset_size_1 !== 0 ? formatNumberToTwoDecimals(asset.sub_asset_size_1, false) : ''}
                              </td>
                              <td 
                                className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_type_2') ? 'font-bold italic' : ''}`}
                                title={asset?.sub_asset_type_2 ? getAssetTypeDescription(asset.sub_asset_type_2) : ''}
                              >
                                {asset?.sub_asset_type_2 || ''}
                              </td>
                              <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_size_2') ? 'font-bold italic' : ''}`}>
                                {asset?.sub_asset_size_2 != null && asset.sub_asset_size_2 !== 0 ? formatNumberToTwoDecimals(asset.sub_asset_size_2, false) : ''}
                              </td>
                              <td 
                                className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_type_3') ? 'font-bold italic' : ''}`}
                                title={asset?.sub_asset_type_3 ? getAssetTypeDescription(asset.sub_asset_type_3) : ''}
                              >
                                {asset?.sub_asset_type_3 || ''}
                              </td>
                              <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_size_3') ? 'font-bold italic' : ''}`}>
                                {asset?.sub_asset_size_3 != null && asset.sub_asset_size_3 !== 0 ? formatNumberToTwoDecimals(asset.sub_asset_size_3, false) : ''}
                              </td>
                              <td 
                                className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_type_4') ? 'font-bold italic' : ''}`}
                                title={asset?.sub_asset_type_4 ? getAssetTypeDescription(asset.sub_asset_type_4) : ''}
                              >
                                {asset?.sub_asset_type_4 || ''}
                              </td>
                              <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_size_4') ? 'font-bold italic' : ''}`}>
                                {asset?.sub_asset_size_4 != null && asset.sub_asset_size_4 !== 0 ? formatNumberToTwoDecimals(asset.sub_asset_size_4, false) : ''}
                              </td>
                              <td 
                                className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_type_5') ? 'font-bold italic' : ''}`}
                                title={asset?.sub_asset_type_5 ? getAssetTypeDescription(asset.sub_asset_type_5) : ''}
                              >
                                {asset?.sub_asset_type_5 || ''}
                              </td>
                              <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_size_5') ? 'font-bold italic' : ''}`}>
                                {asset?.sub_asset_size_5 != null && asset.sub_asset_size_5 !== 0 ? formatNumberToTwoDecimals(asset.sub_asset_size_5, false) : ''}
                              </td>
                              <td 
                                className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_type_6') ? 'font-bold italic' : ''}`}
                                title={asset?.sub_asset_type_6 ? getAssetTypeDescription(asset.sub_asset_type_6) : ''}
                              >
                                {asset?.sub_asset_type_6 || ''}
                              </td>
                              <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_size_6') ? 'font-bold italic' : ''}`}>
                                {asset?.sub_asset_size_6 != null && asset.sub_asset_size_6 !== 0 ? formatNumberToTwoDecimals(asset.sub_asset_size_6, false) : ''}
                              </td>
                            </tr>
                          );
                        }
                        
                        const handleAssetIdClick = (e: any) => {
                          e.stopPropagation();
                          const assetBuildingNumber = asset?.building_number || buildingNumber;
                          window.dispatchEvent(new CustomEvent('openAssetView', {
                            detail: {
                              assetDbId: row.asset_id,
                              assetId: String(row.asset_id),
                              buildingNumber: assetBuildingNumber,
                              taxRegion: undefined
                            }
                          }));
                        };
                        
                        return (
                          <tr key={`${row.asset_id}-before`} style={{ backgroundColor: bgColor }}>
                            <td className="border border-gray-300 px-2 py-1.5 text-right font-semibold" rowSpan={2} style={{ verticalAlign: 'middle' }}>
                              <button
                                onClick={handleAssetIdClick}
                                className="text-theme-link hover:text-theme-link-hover hover:underline cursor-pointer font-semibold"
                                title="פתח פרטי נכס"
                              >
                                {row.asset_id}
                              </button>
                            </td>
                            <td className="border border-gray-300 px-2 py-1.5 text-right font-semibold">לפני</td>
                            {!isResident && (
                              <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'business_distribution_area') ? 'font-bold italic' : ''}`}>
                                {asset?.business_distribution_area != null && asset.business_distribution_area !== 0 ? formatNumberToTwoDecimals(asset.business_distribution_area, false) : ''}
                              </td>
                            )}
                            {!isResident && (
                              <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'shared_parking_area') ? 'font-bold italic' : ''}`}>
                                {asset?.shared_parking_area != null && asset.shared_parking_area !== 0 ? formatNumberToTwoDecimals(asset.shared_parking_area, false) : ''}
                              </td>
                            )}
                            {!isResident && (
                              <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'number_of_parking_units') ? 'font-bold italic' : ''}`}>
                                {asset?.number_of_parking_units != null && asset.number_of_parking_units !== 0 ? String(asset.number_of_parking_units) : ''}
                              </td>
                            )}
                            <td 
                              className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'main_asset_type') ? 'font-bold italic' : ''}`}
                              title={asset?.main_asset_type ? getAssetTypeDescription(asset.main_asset_type) : ''}
                            >
                              {asset?.main_asset_type || ''}
                            </td>
                            <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'asset_size') ? 'font-bold italic' : ''}`}>
                              {asset?.asset_size != null && asset.asset_size !== 0 ? formatNumberToTwoDecimals(asset.asset_size, false) : ''}
                            </td>
                            <td 
                              className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_type_1') ? 'font-bold italic' : ''}`}
                              title={asset?.sub_asset_type_1 ? getAssetTypeDescription(asset.sub_asset_type_1) : ''}
                            >
                              {asset?.sub_asset_type_1 || ''}
                            </td>
                            <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_size_1') ? 'font-bold italic' : ''}`}>
                              {asset?.sub_asset_size_1 != null && asset.sub_asset_size_1 !== 0 ? formatNumberToTwoDecimals(asset.sub_asset_size_1, false) : ''}
                            </td>
                            <td 
                              className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_type_2') ? 'font-bold italic' : ''}`}
                              title={asset?.sub_asset_type_2 ? getAssetTypeDescription(asset.sub_asset_type_2) : ''}
                            >
                              {asset?.sub_asset_type_2 || ''}
                            </td>
                            <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_size_2') ? 'font-bold italic' : ''}`}>
                              {asset?.sub_asset_size_2 != null && asset.sub_asset_size_2 !== 0 ? formatNumberToTwoDecimals(asset.sub_asset_size_2, false) : ''}
                            </td>
                            <td 
                              className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_type_3') ? 'font-bold italic' : ''}`}
                              title={asset?.sub_asset_type_3 ? getAssetTypeDescription(asset.sub_asset_type_3) : ''}
                            >
                              {asset?.sub_asset_type_3 || ''}
                            </td>
                            <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_size_3') ? 'font-bold italic' : ''}`}>
                              {asset?.sub_asset_size_3 != null && asset.sub_asset_size_3 !== 0 ? formatNumberToTwoDecimals(asset.sub_asset_size_3, false) : ''}
                            </td>
                            <td 
                              className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_type_4') ? 'font-bold italic' : ''}`}
                              title={asset?.sub_asset_type_4 ? getAssetTypeDescription(asset.sub_asset_type_4) : ''}
                            >
                              {asset?.sub_asset_type_4 || ''}
                            </td>
                            <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_size_4') ? 'font-bold italic' : ''}`}>
                              {asset?.sub_asset_size_4 != null && asset.sub_asset_size_4 !== 0 ? formatNumberToTwoDecimals(asset.sub_asset_size_4, false) : ''}
                            </td>
                            <td 
                              className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_type_5') ? 'font-bold italic' : ''}`}
                              title={asset?.sub_asset_type_5 ? getAssetTypeDescription(asset.sub_asset_type_5) : ''}
                            >
                              {asset?.sub_asset_type_5 || ''}
                            </td>
                            <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_size_5') ? 'font-bold italic' : ''}`}>
                              {asset?.sub_asset_size_5 != null && asset.sub_asset_size_5 !== 0 ? formatNumberToTwoDecimals(asset.sub_asset_size_5, false) : ''}
                            </td>
                            <td 
                              className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_type_6') ? 'font-bold italic' : ''}`}
                              title={asset?.sub_asset_type_6 ? getAssetTypeDescription(asset.sub_asset_type_6) : ''}
                            >
                              {asset?.sub_asset_type_6 || ''}
                            </td>
                            <td className={`border border-gray-300 px-2 py-1.5 text-right ${isValueChanged(row.asset_id, 'sub_asset_size_6') ? 'font-bold italic' : ''}`}>
                              {asset?.sub_asset_size_6 != null && asset.sub_asset_size_6 !== 0 ? formatNumberToTwoDecimals(asset.sub_asset_size_6, false) : ''}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ) : displayHistory.length === 0 ? (
            <div className="text-center py-12 text-gray-500">אין היסטוריית פיזור עבור מבנה זה</div>
          ) : null}
        </div>
      </div>
    );

  if (inline) {
    return content;
  }

  return (
    <div
      className={`fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4 transition-opacity duration-300 ${
        isClosing ? 'opacity-0' : 'opacity-100'
      }`}
      dir="rtl"
    >
      {content}
    </div>
  );
}


