/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import {
  Search,
  Loader2,
  History,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  TicketPercent,
  UserRoundCheck,
  ShieldCheck,
  CircleDollarSign,
  Gift,
  Undo2,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CompactDateTimeRangePicker } from '@/components/compact-date-time-range-picker'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { CopyButton } from '@/components/copy-button'
import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { MultiSelect } from '@/components/multi-select'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { IconBadge } from '@/components/ui/icon-badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { formatQuotaWithCurrency, getCurrencyDisplay } from '@/lib/currency'
import { formatNumber, formatQuota } from '@/lib/format'

import { useBillingHistory } from '../../hooks/use-billing-history'
import {
  getStatusConfig,
  getPaymentMethodName,
  formatTimestamp,
} from '../../lib/billing'
import type { BillingRecordType } from '../../types'

const historyAmountOptions = {
  digitsLarge: 2,
  digitsSmall: 2,
  abbreviate: false,
}

interface BillingHistoryDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

const BILLING_SKELETON_IDS = ['one', 'two', 'three', 'four', 'five']

export function BillingHistoryDialog({
  open,
  onOpenChange,
}: BillingHistoryDialogProps) {
  const { t } = useTranslation()
  const {
    records,
    total,
    totalQuota,
    page,
    pageSize,
    keyword,
    userKeyword,
    types,
    startTime,
    endTime,
    loading,
    completing,
    isAdmin,
    handlePageChange,
    handlePageSizeChange,
    handleKeywordChange,
    handleUserKeywordChange,
    handleTypesChange,
    handleStartTimeChange,
    handleEndTimeChange,
    handleApplyFilters,
    handleCompleteOrder,
  } = useBillingHistory({ enabled: open })

  const [confirmTradeNo, setConfirmTradeNo] = useState<string | null>(null)

  const totalPages = Math.ceil(total / pageSize)
  const typeOptions = useMemo(
    () => [
      { value: 'online_topup', label: t('Online Top-up') },
      { value: 'redemption', label: t('Redemption Code') },
      { value: 'affiliate_transfer', label: t('Affiliate Transfer') },
      { value: 'admin_adjustment', label: t('Admin Adjustment') },
      { value: 'lottery_reward', label: t('Lottery Reward') },
      { value: 'lottery_reversal', label: t('Lottery Reward Reversal') },
    ],
    [t]
  )
  const getTypeConfig = (type: BillingRecordType) => {
    switch (type) {
      case 'redemption':
        return {
          label: t('Redemption Code'),
          icon: TicketPercent,
          variant: 'purple' as const,
        }
      case 'affiliate_transfer':
        return {
          label: t('Affiliate Transfer'),
          icon: UserRoundCheck,
          variant: 'info' as const,
        }
      case 'admin_adjustment':
        return {
          label: t('Admin Adjustment'),
          icon: ShieldCheck,
          variant: 'warning' as const,
        }
      case 'lottery_reward':
        return {
          label: t('Lottery Reward'),
          icon: Gift,
          variant: 'success' as const,
        }
      case 'lottery_reversal':
        return {
          label: t('Lottery Reward Reversal'),
          icon: Undo2,
          variant: 'warning' as const,
        }
      default:
        return {
          label: t('Online Top-up'),
          icon: CreditCard,
          variant: 'success' as const,
        }
    }
  }
  const showTokens = getCurrencyDisplay().meta.kind === 'tokens'

  const handleConfirmComplete = async () => {
    if (confirmTradeNo) {
      const success = await handleCompleteOrder(confirmTradeNo)
      if (success) {
        setConfirmTradeNo(null)
      }
    }
  }

  const handleFilterKeyDown = (
    event: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      handleApplyFilters()
    }
  }

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title={
          <>
            <IconBadge tone='primary' size='title'>
              <History />
            </IconBadge>
            {t('Order History')}
          </>
        }
        headerClassName='border-b pb-3 pe-7'
        titleClassName='flex items-center gap-2.5 font-semibold leading-snug'
        descriptionClassName='max-sm:sr-only'
        footerClassName='py-3 sm:py-4'
        footer={
          !loading && (
            <div className='flex w-full min-w-0 flex-wrap items-center justify-center gap-2 sm:justify-between'>
              <div className='text-muted-foreground text-xs tabular-nums max-sm:sr-only'>
                {t('Showing')} {total === 0 ? 0 : (page - 1) * pageSize + 1}-
                {Math.min(page * pageSize, total)} {t('of')} {total}
              </div>
              <div className='flex flex-wrap items-center justify-center gap-2'>
                <div className='flex items-center gap-2'>
                  <Label className='text-muted-foreground hidden text-xs whitespace-nowrap sm:block'>
                    {t('Rows per page')}
                  </Label>
                  <Select
                    items={[
                      { value: '10', label: '10' },
                      { value: '20', label: '20' },
                      { value: '50', label: '50' },
                      { value: '100', label: '100' },
                    ]}
                    value={pageSize.toString()}
                    onValueChange={(value) =>
                      value !== null &&
                      handlePageSizeChange(Number.parseInt(value))
                    }
                  >
                    <SelectTrigger
                      aria-label={t('Rows per page')}
                      className='h-8 w-[4.75rem]'
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent alignItemWithTrigger={false}>
                      <SelectGroup>
                        <SelectItem value='10'>10</SelectItem>
                        <SelectItem value='20'>20</SelectItem>
                        <SelectItem value='50'>50</SelectItem>
                        <SelectItem value='100'>100</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  variant='outline'
                  size='sm'
                  aria-label={t('Go to previous page')}
                  onClick={() => handlePageChange(page - 1)}
                  disabled={page <= 1}
                  className='h-8 w-8 p-0'
                >
                  <ChevronLeft className='h-4 w-4' />
                </Button>
                <div className='text-muted-foreground flex items-center gap-1 text-sm tabular-nums'>
                  <span className='font-medium'>{page}</span>
                  <span>/</span>
                  <span>{Math.max(totalPages, 1)}</span>
                </div>
                <Button
                  variant='outline'
                  size='sm'
                  aria-label={t('Go to next page')}
                  onClick={() => handlePageChange(page + 1)}
                  disabled={totalPages === 0 || page >= totalPages}
                  className='h-8 w-8 p-0'
                >
                  <ChevronRight className='h-4 w-4' />
                </Button>
              </div>
            </div>
          )
        }
        description={t(
          'View balance changes from top-ups, redemptions, affiliate transfers, and administrator adjustments'
        )}
        contentClassName='gap-3 overflow-hidden max-sm:max-w-[calc(100%-1rem)] sm:max-w-4xl'
        contentHeight='auto'
        bodyClassName='space-y-3'
      >
        <div className='min-h-0 space-y-3'>
          {/* Search and Filter Bar */}
          <div className='bg-muted/25 grid min-w-0 gap-2 rounded-xl border p-3'>
            <div className='flex min-w-0 flex-col gap-2 sm:flex-row'>
              <div className='relative min-w-0 flex-1'>
                <Search
                  aria-hidden='true'
                  className='text-muted-foreground absolute top-1/2 left-3 size-4 -translate-y-1/2'
                />
                <Input
                  aria-label={t('Search by order number...')}
                  placeholder={t('Search by order number...')}
                  value={keyword}
                  onChange={(e) => handleKeywordChange(e.target.value)}
                  onKeyDown={handleFilterKeyDown}
                  className='bg-background h-9 pl-9'
                />
              </div>
              {isAdmin && (
                <div className='relative min-w-0 flex-1'>
                  <Search
                    aria-hidden='true'
                    className='text-muted-foreground absolute top-1/2 left-3 size-4 -translate-y-1/2'
                  />
                  <Input
                    aria-label={t('Search users by ID or name...')}
                    placeholder={t('Search users by ID or name...')}
                    value={userKeyword}
                    onChange={(e) => handleUserKeywordChange(e.target.value)}
                    onKeyDown={handleFilterKeyDown}
                    className='bg-background h-9 pl-9'
                  />
                </div>
              )}
              <div className='min-w-0 flex-1'>
                <MultiSelect
                  maxVisibleChips={1}
                  renderSelectedSummary={
                    types.length === typeOptions.length
                      ? () => t('All transaction types')
                      : undefined
                  }
                  options={typeOptions}
                  selected={types}
                  onChange={handleTypesChange}
                  placeholder={t('All transaction types')}
                  className='bg-background min-h-9 [&_[data-slot=combobox-chip-input]]:min-w-0'
                />
              </div>
            </div>
            <div className='flex min-w-0 flex-wrap items-center gap-2'>
              <CompactDateTimeRangePicker
                start={startTime}
                end={endTime}
                className='bg-background h-auto min-h-9 min-w-0 flex-[1_1_13rem] py-1 text-xs [&>span]:text-balance [&>span]:whitespace-normal'
                onChange={({ start, end }) => {
                  handleStartTimeChange(start)
                  handleEndTimeChange(end)
                }}
              />
              <Button
                type='button'
                onClick={handleApplyFilters}
                disabled={loading}
                className='h-9 grow gap-1.5 sm:min-w-24 sm:grow-0'
              >
                {loading ? (
                  <Loader2 className='size-4 animate-spin' />
                ) : (
                  <Search className='size-4' />
                )}
                {t('Search')}
              </Button>
            </div>
          </div>

          <div className='flex min-w-0 flex-wrap items-center justify-between gap-2 px-1 py-0.5'>
            <div className='text-muted-foreground flex min-w-0 items-center gap-2 text-sm'>
              <CircleDollarSign className='text-primary size-4 shrink-0' />
              <span>{t('Total Amount')}</span>
            </div>
            {loading ? (
              <Skeleton className='h-5 w-24' />
            ) : (
              <span
                className={`text-lg font-semibold tracking-tight [overflow-wrap:anywhere] tabular-nums ${totalQuota < 0 ? 'text-destructive' : 'text-foreground'}`}
              >
                {formatQuota(totalQuota)}
              </span>
            )}
          </div>

          {/* Records List */}
          <div>
            {loading && (
              <div className='space-y-3'>
                {BILLING_SKELETON_IDS.map((id) => (
                  <div key={id} className='rounded-lg border p-3 sm:p-4'>
                    <div className='flex items-start justify-between'>
                      <div className='flex-1 space-y-2'>
                        <Skeleton className='h-4 w-48' />
                        <Skeleton className='h-3 w-32' />
                      </div>
                      <Skeleton className='h-5 w-16' />
                    </div>
                    <div className='mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4'>
                      <Skeleton className='h-3 w-full' />
                      <Skeleton className='h-3 w-full' />
                      <Skeleton className='h-3 w-full' />
                    </div>
                  </div>
                ))}
              </div>
            )}
            {!loading && records.length === 0 && (
              <EmptyState
                bordered
                icon={History}
                className='min-h-40'
                title={t('No billing records found')}
                description={
                  keyword
                    ? t('Try adjusting your search')
                    : t('Your transaction history will appear here')
                }
              />
            )}
            {!loading && records.length > 0 && (
              <div className='divide-y overflow-hidden rounded-xl border'>
                {records.map((record) => {
                  const statusConfig = getStatusConfig(record.status)
                  const typeConfig = getTypeConfig(record.type)
                  const TypeIcon = typeConfig.icon
                  return (
                    <div
                      key={record.id}
                      className='grid min-w-0 items-center gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:gap-4 sm:px-4'
                    >
                      <div className='min-w-0'>
                        <div className='flex items-start justify-between gap-2'>
                          <div className='min-w-0 flex-1 space-y-1'>
                            <div className='flex min-w-0 flex-wrap items-center gap-2'>
                              <StatusBadge
                                variant={typeConfig.variant}
                                size='sm'
                                copyable={false}
                              >
                                <TypeIcon className='size-3' />
                                {typeConfig.label}
                              </StatusBadge>
                              {isAdmin && record.user_id != null && (
                                <StatusBadge
                                  label={`${record.username || record.display_name || t('User')} (${record.user_id})`}
                                  variant='neutral'
                                  className='max-w-full'
                                  size='sm'
                                  copyText={String(record.user_id)}
                                />
                              )}
                            </div>
                            <div className='text-muted-foreground text-xs'>
                              {formatTimestamp(record.created_at)}
                            </div>
                          </div>
                          {record.type === 'online_topup' && (
                            <StatusBadge
                              label={t(statusConfig.label)}
                              variant={statusConfig.variant}
                              showDot
                              copyable={false}
                            />
                          )}
                        </div>

                        {record.reference && (
                          <div className='mt-0.5 flex min-w-0 items-center gap-1.5'>
                            <code
                              title={record.reference}
                              className='text-muted-foreground min-w-0 truncate font-mono text-xs'
                            >
                              {record.reference}
                            </code>
                            <CopyButton
                              value={record.reference}
                              className='size-7'
                              iconClassName='size-3.5'
                              tooltip={t('Copy reference')}
                            />
                          </div>
                        )}
                      </div>
                      <div className='grid grid-cols-3 gap-2 [overflow-wrap:anywhere] sm:text-end [&>div:last-child]:col-end-4 [&>div:last-child]:text-end'>
                        <div className='space-y-1'>
                          <p className='text-muted-foreground text-xs'>
                            {t('Payment Method')}
                          </p>
                          <div className='text-sm font-medium'>
                            {record.type === 'online_topup'
                              ? getPaymentMethodName(record.payment_method, t)
                              : typeConfig.label}
                          </div>
                        </div>
                        <div className='space-y-1'>
                          <p className='text-muted-foreground text-xs'>
                            {t('Quota Change')}
                          </p>
                          <div
                            className={`text-sm font-semibold tabular-nums ${record.quota < 0 ? 'text-destructive' : 'text-success'}`}
                          >
                            {record.quota > 0 ? '+' : ''}
                            {showTokens && record.type === 'online_topup'
                              ? formatQuotaWithCurrency(
                                  record.quota,
                                  historyAmountOptions
                                )
                              : formatQuota(record.quota)}
                          </div>
                        </div>
                        {record.type === 'online_topup' && (
                          <div className='space-y-1'>
                            <p className='text-muted-foreground text-xs'>
                              {t('Payment')}
                            </p>
                            <div className='text-sm font-semibold tabular-nums'>
                              {formatNumber(record.money)}
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Admin Actions */}
                      {isAdmin &&
                        record.type === 'online_topup' &&
                        record.status === 'pending' && (
                          <div className='flex justify-end sm:col-span-2'>
                            <Button
                              size='sm'
                              variant='outline'
                              onClick={() =>
                                setConfirmTradeNo(record.reference)
                              }
                              disabled={completing}
                            >
                              {t('Complete Order')}
                            </Button>
                          </div>
                        )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </Dialog>

      <ConfirmDialog
        open={!!confirmTradeNo}
        onOpenChange={(open) => {
          if (!open && !completing) setConfirmTradeNo(null)
        }}
        title={t('Complete Order')}
        desc={t(
          'Are you sure you want to manually complete this order? The user will be credited with the corresponding quota.'
        )}
        confirmText={completing ? t('Processing...') : t('Confirm')}
        isLoading={completing}
        handleConfirm={handleConfirmComplete}
      >
        <code className='bg-muted/60 rounded-lg px-3 py-2 text-xs break-all'>
          {confirmTradeNo}
        </code>
      </ConfirmDialog>
    </>
  )
}
