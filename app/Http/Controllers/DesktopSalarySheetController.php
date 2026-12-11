<?php

namespace App\Http\Controllers;

use App\Models\Coordinator;
use App\Models\EmployersSalarySheetItem;
use App\Models\Job;
use App\Models\PositionWiseSalaryRule;
use App\Models\Promoter;
use App\Models\PromoterPosition;
use App\Models\SalarySheet;
use App\Models\User;
use Closure;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

/**
 * JSON used by the desktop app (see /desktop).
 */
class DesktopSalarySheetController extends Controller
{
    public function __construct()
    {
        $this->middleware(['auth', 'permission:view salary sheets']);
        $this->middleware('permission:create salary sheets')->only(['jobs', 'job', 'store']);
        $this->middleware('permission:edit salary sheets')->only('update');
        $this->middleware('permission:create salary sheets|edit salary sheets')->only('lookups');
    }

    public function me()
    {
        $user = auth()->user();

        return response()->json([
            'name' => $user->name,
            'email' => $user->email,
            'roles' => $user->getRoleNames(),
            'can' => [
                'create' => $user->can('create salary sheets'),
                'edit' => $user->can('edit salary sheets'),
                'rates' => $this->canEditRates(),
                'allowances' => $user->can('manage job allowance rules'),
            ],
            'lists' => DesktopListController::access($user),
        ]);
    }

    public function index()
    {
        $sheets = $this->visibleSheets()
            ->with(['job.client', 'items'])
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->get();

        return response()->json([
            'sheets' => $sheets->map(fn (SalarySheet $sheet) => $this->summary($sheet)),
        ]);
    }

    public function show(int $id)
    {
        return response()->json(['sheet' => $this->detail($this->visibleSheets()->findOrFail($id))]);
    }

    /**
     * The lists the editor picks from.
     */
    public function lookups()
    {
        return response()->json([
            'promoters' => Promoter::where('status', 'active')->orderBy('promoter_name')->get()
                ->map(fn ($promoter) => [
                    'id' => $promoter->id,
                    'code' => $promoter->promoter_id,
                    'name' => $promoter->promoter_name,
                    'position_id' => $promoter->position_id,
                    'bank' => $this->promoterBank($promoter),
                ]),
            'positions' => PromoterPosition::active()->orderBy('position_name')->get()
                ->map(fn ($position) => ['id' => $position->id, 'name' => $position->position_name]),
            'coordinators' => Coordinator::where('status', 'active')->orderBy('coordinator_name')->get()
                ->map(fn ($coordinator) => [
                    'id' => $coordinator->id,
                    'name' => $coordinator->coordinator_name,
                    'bank' => $this->bankLine($coordinator->bank_name, $coordinator->bank_branch_name, $coordinator->account_number),
                ]),
            'reporters' => User::role('reporter')->orderBy('name')->get(['id', 'name']),
        ]);
    }

    /**
     * Jobs a new sheet can be made for.
     */
    public function jobs(Request $request)
    {
        $search = trim((string) $request->query('q', ''));

        $jobs = $this->openJobs()
            ->with('client')
            ->when($search !== '', fn ($query) => $query->where(fn ($q) => $q
                ->where('job_number', 'like', "%{$search}%")
                ->orWhere('job_name', 'like', "%{$search}%")
                ->orWhereHas('client', fn ($client) => $client->where('name', 'like', "%{$search}%"))))
            ->orderByDesc('created_at')
            ->limit(30)
            ->get();

        return response()->json(['jobs' => $jobs->map(fn (Job $job) => $this->jobSummary($job))]);
    }

    public function job(int $id)
    {
        $job = $this->openJobs()->findOrFail($id);

        return response()->json(['job' => $this->jobSummary($job) + $this->jobSettings($job)]);
    }

    public function store(Request $request)
    {
        $data = $this->validateSheet($request, [
            'job_id' => 'required|integer',
            'rows' => 'required|array|min:1|max:500',
        ]);

        $job = $this->openJobs()->find($data['job_id']);
        abort_unless($job, 422, "That job is completed or isn't assigned to you, so it can't have new sheets.");

        $sheet = $this->transaction(function () use ($job, $data) {
            $sheet = SalarySheet::create([
                'sheet_no' => SalarySheet::generateSheetNumber(),
                'job_id' => $job->id,
                'status' => 'draft',
                'created_by' => auth()->id(),
            ]);
            $this->saveSheet($sheet, $job, $data);

            return $sheet;
        });

        return $this->saved($sheet, $data);
    }

    public function update(Request $request, int $id)
    {
        $data = $this->validateSheet($request, [
            'revision' => 'required|string',
            'rows' => [$request->boolean('submit') ? 'required' : 'present', 'array', 'max:500'],
        ]);

        $sheet = $this->transaction(function () use ($id, $data) {
            $sheet = $this->visibleSheets()->with(['job', 'items'])->lockForUpdate()->findOrFail($id);

            abort_unless($this->isEditable($sheet), 409, "This sheet can't be edited any more. It may have just been submitted or approved.");
            abort_unless(
                hash_equals($this->revision($sheet), $data['revision']),
                409,
                'Someone else changed this sheet after you opened it. Cancel and open it again to see their changes.'
            );

            $this->saveSheet($sheet, $sheet->job, $data);

            return $sheet;
        });

        return $this->saved($sheet, $data);
    }

    // ---- Saving -----------------------------------------------------------

    private function validateSheet(Request $request, array $extra): array
    {
        $money = ['required', 'numeric', 'min:0', 'max:99999999'];

        return $request->validate($extra + [
            'submit' => 'required|boolean',
            'reporter_id' => ['nullable', Rule::in(User::role('reporter')->pluck('id'))],
            'location' => 'nullable|string|max:255',
            'start_date' => 'nullable|date_format:Y-m-d',
            'end_date' => 'nullable|date_format:Y-m-d|after_or_equal:start_date',
            'notes' => 'nullable|string|max:1000',
            'rates' => 'array',
            'rates.*' => $money,
            'allowance_rules' => 'nullable|array|max:30',
            'allowance_rules.*.name' => 'required|string|max:255|distinct:ignore_case',
            'allowance_rules.*.amount' => $money,
            'allowance_rules.*.per_day' => 'required|boolean',
            'rows.*.id' => 'nullable|integer',
            'rows.*.promoter_id' => ['required', 'integer', Rule::in(Promoter::pluck('id'))],
            'rows.*.position_id' => ['required', 'integer', Rule::in(PromoterPosition::pluck('id'))],
            'rows.*.coordinator_id' => ['nullable', 'integer', Rule::in(Coordinator::pluck('id'))],
            'rows.*.location' => 'nullable|string|max:255',
            'rows.*.attendance' => ['present', 'array', function (string $attribute, mixed $value, Closure $fail) {
                foreach (array_keys((array) $value) as $date) {
                    if (! preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $date)) {
                        $fail('An attendance date is not valid.');
                    }
                }
            }],
            'rows.*.attendance.*' => 'integer|min:0|max:99',
            'rows.*.allowances' => 'present|array',
            'rows.*.allowances.*' => $money,
            'rows.*.base' => $money,
            'rows.*.expenses' => $money,
            'rows.*.hold' => $money,
            'rows.*.coordination' => $money,
        ]);
    }

    /**
     * Sheet and item numbers are "highest + 1", so two people saving at the same moment
     * can pick the same one. The loser just tries again.
     */
    private function transaction(Closure $save): SalarySheet
    {
        return retry(3, fn () => DB::transaction($save), 50, fn ($error) => $error instanceof UniqueConstraintViolationException);
    }

    private function saveSheet(SalarySheet $sheet, Job $job, array $data): void
    {
        $this->saveRates($job, $data['rates'] ?? []);
        $this->saveAllowanceRules($job, $data['allowance_rules'] ?? null);

        $sheet->update([
            'location' => $data['location'] ?? null,
            'start_date' => $data['start_date'] ?? null,
            'end_date' => $data['end_date'] ?? null,
            'notes' => $data['notes'] ?? null,
            'status' => $data['submit'] ? 'complete' : $sheet->status,
        ]);

        $rates = $this->rates($job);
        $promoters = Promoter::all()->keyBy('id');
        $positions = PromoterPosition::all()->keyBy('id');
        $coordinators = Coordinator::all()->keyBy('id');
        $oldItems = $sheet->items->keyBy('id');

        // Existing rows are updated in place so their ids, item numbers and salary slip links survive.
        foreach ($data['rows'] as $row) {
            $item = $oldItems->pull((int) ($row['id'] ?? 0)) ?? new EmployersSalarySheetItem([
                'no' => EmployersSalarySheetItem::generateItemNumber(),
                'sheet_no' => $sheet->sheet_no,
                'job_id' => $job->id,
            ]);

            $this->fillItem(
                $item,
                $row,
                $promoters[$row['promoter_id']],
                $positions[$row['position_id']],
                $coordinators->get($row['coordinator_id'] ?? null),
                $coordinators,
                $rates->get($row['position_id'])
            )->save();
        }

        EmployersSalarySheetItem::whereKey($oldItems->keys())->delete();
    }

    private function fillItem(
        EmployersSalarySheetItem $item,
        array $row,
        Promoter $promoter,
        PromoterPosition $position,
        ?Coordinator $coordinator,
        $coordinators,
        $rate
    ): EmployersSalarySheetItem {
        $attendance = array_map('intval', $row['attendance']);
        $allowances = array_map('floatval', $row['allowances']);
        $days = array_sum($attendance);
        $attendanceAmount = $rate === null ? (float) $row['base'] : (float) $rate * $days;

        // Some website rows have a typed-in day total, so only replace it when the days really changed.
        $unchanged = $item->exists
            && array_filter($attendance) == array_filter($item->daily_attendance)
            && (int) $item->position_id === $position->id;
        if ($unchanged) {
            $days = $item->attendance_total;
            $attendanceAmount = $item->attendance_amount;
        }

        // Keep the details of a coordinator who has since been deleted.
        $coordinatorDetails = null;
        if ($coordinator) {
            $coordinatorDetails = [
                'coordinator_id' => $coordinator->coordinator_id,
                'current_coordinator' => $coordinator->coordinator_name,
                'amount' => (float) $row['coordination'],
                'bank_name' => $coordinator->bank_name,
                'bank_branch_name' => $coordinator->bank_branch_name,
                'account_number' => $coordinator->account_number,
            ];
        } elseif ($item->coordinator_id && ! $coordinators->contains('coordinator_id', $item->coordinator_id)) {
            $coordinatorDetails = $item->coordinator_details;
        }

        $food = (float) $item->food_allowance;
        $accommodation = (float) $item->accommodation_allowance;

        return $item->fill([
            'location' => $row['location'] ?? null,
            'position_id' => $position->id,
            'promoter_id' => $promoter->id,
            'attendance_data' => [
                'attendance' => $attendance,
                'total' => (int) $days,
                'amount' => (float) $attendanceAmount,
                'promoter_id' => (string) $promoter->id,
                'promoter_name' => $promoter->promoter_name,
                'position' => $position->position_name,
            ],
            'payment_data' => [
                'amount' => (float) $row['base'],
                'food_allowance' => $food,
                'expenses' => (float) $row['expenses'],
                'accommodation_allowance' => $accommodation,
                'hold_for_weeks' => (float) $row['hold'],
                // Same sum as the website's form: expenses are paid back, only the hold is taken off.
                'net_amount' => round(
                    $row['base'] + $food + $accommodation + array_sum($allowances) + $row['expenses'] - $row['hold'],
                    2
                ),
            ],
            'coordinator_details' => $coordinatorDetails,
            'allowances_data' => $allowances ?: null,
        ]);
    }

    private function saveRates(Job $job, array $rates): void
    {
        if (! $rates) {
            return;
        }

        abort_unless($this->canEditRates(), 403, "Your account can't change day rates.");

        foreach ($rates as $positionId => $amount) {
            abort_unless(PromoterPosition::whereKey($positionId)->exists(), 422, 'That position no longer exists.');
            PositionWiseSalaryRule::updateOrCreate(
                ['job_id' => $job->id, 'position_id' => $positionId],
                ['amount' => $amount, 'status' => 'active']
            );
        }
    }

    private function saveAllowanceRules(Job $job, ?array $rules): void
    {
        if ($rules === null) {
            return;
        }

        abort_unless(auth()->user()->can('manage job allowance rules'), 403, "Your account can't change a job's allowances.");

        $job->update(['allowance' => array_map(fn ($rule) => [
            'allowance_name' => $rule['name'],
            'price' => (float) $rule['amount'],
            'multiply_by_attendance' => (bool) $rule['per_day'],
        ], array_values($rules))]);
    }

    private function saved(SalarySheet $sheet, array $data)
    {
        // The sheet is already saved by now, so a mail problem is a warning rather than an error.
        $warning = $data['submit']
            ? app(SalarySheetController::class)->sendCompleteNotificationToReporters($sheet, $data['reporter_id'] ?? null)
            : null;

        return response()->json(['sheet' => $this->detail(SalarySheet::findOrFail($sheet->id)), 'warning' => $warning]);
    }

    // ---- Access -----------------------------------------------------------

    /**
     * Officers and reporters only see sheets for jobs assigned to them.
     */
    private function visibleSheets(): Builder
    {
        $user = auth()->user();
        $query = SalarySheet::query();

        if ($user->hasRole('officer')) {
            $query->whereHas('job', fn ($job) => $job->where('officer_id', $user->id));
        } elseif ($user->hasRole('reporter')) {
            $query->whereHas('job', fn ($job) => $job->where('reporter_id', $user->id));
        }

        return $query;
    }

    private function openJobs(): Builder
    {
        $user = auth()->user();

        return Job::query()
            ->where('status', '!=', 'completed')
            ->when($user->hasRole('officer'), fn ($query) => $query->where('officer_id', $user->id));
    }

    private function isEditable(SalarySheet $sheet): bool
    {
        return in_array($sheet->status, ['draft', 'reject']) && $sheet->job && $sheet->job->status !== 'completed';
    }

    private function canEditRates(): bool
    {
        $user = auth()->user();

        return $user->can('create position wise salary rules') && $user->can('edit position wise salary rules');
    }

    /**
     * Changes whenever the sheet or any of its rows change, to catch two people editing at once.
     */
    private function revision(SalarySheet $sheet): string
    {
        return sha1(json_encode([
            $sheet->getRawOriginal(),
            $sheet->items->sortBy('id')->map->getRawOriginal()->values(),
        ]));
    }

    // ---- Output -----------------------------------------------------------

    private function detail(SalarySheet $sheet): array
    {
        $sheet->load(['job.client', 'job.officer', 'job.reporter', 'items.position', 'creator']);

        // Older items only carry the promoter inside attendance_data, so resolve both here.
        $promoterIds = $sheet->items->map(fn ($item) => $this->promoterId($item))->filter()->unique();
        $promoters = Promoter::whereIn('id', $promoterIds)->get()->keyBy('id');
        $coordinatorIds = Coordinator::pluck('id', 'coordinator_id');
        $canEdit = auth()->user()->can('edit salary sheets') && $this->isEditable($sheet);

        return $this->summary($sheet) + [
            'notes' => $sheet->notes,
            'decline_reason' => $sheet->status === 'reject' ? $sheet->decline_reason : null,
            'officer' => $sheet->job?->officer?->name,
            'reporter' => $sheet->job?->reporter?->name,
            'created_by' => $sheet->creator?->name,
            'can_edit' => $canEdit,
            'revision' => $this->revision($sheet),
            'settings' => $canEdit ? $this->jobSettings($sheet->job) : null,
            'rows' => $sheet->items->sortBy('id')->map(fn ($item) => $this->row(
                $item,
                $promoters->get($this->promoterId($item)),
                $coordinatorIds->get($item->coordinator_id)
            ))->values(),
        ];
    }

    private function jobSummary(Job $job): array
    {
        return [
            'id' => $job->id,
            'number' => $job->job_number,
            'name' => $job->job_name,
            'client' => $job->client?->name,
        ];
    }

    /**
     * What the editor needs to work out pay for a job.
     */
    private function jobSettings(Job $job): array
    {
        return [
            'start_date' => $job->start_date?->format('Y-m-d'),
            'end_date' => $job->end_date?->format('Y-m-d'),
            'location' => $job->default_location,
            'hold' => (float) $job->default_hold_for_8_weeks,
            'expenses' => (float) $job->default_expenses,
            'coordinator_fee' => (float) $job->default_coordinator_fee,
            'reporter_id' => $job->reporter_id,
            'rates' => (object) $this->rates($job)->map(fn ($amount) => (float) $amount)->all(),
            'allowances' => collect($job->allowance ?? [])->map(fn ($rule) => [
                'name' => $rule['allowance_name'] ?? 'Allowance',
                'amount' => (float) ($rule['price'] ?? 0),
                'per_day' => filter_var($rule['multiply_by_attendance'] ?? false, FILTER_VALIDATE_BOOLEAN),
            ])->values(),
        ];
    }

    private function rates(Job $job)
    {
        return PositionWiseSalaryRule::active()->where('job_id', $job->id)->pluck('amount', 'position_id');
    }

    private function summary(SalarySheet $sheet): array
    {
        $net = (float) $sheet->total_amount;
        $coordination = (float) $sheet->total_coordination_fee;
        $daysWorked = $sheet->items->flatMap(fn ($item) => array_keys(array_filter($item->daily_attendance)));

        return [
            'id' => $sheet->id,
            'sheet_no' => $sheet->sheet_no,
            'status' => $sheet->status,
            'location' => $sheet->location,
            'start_date' => $sheet->start_date?->format('Y-m-d'),
            'end_date' => $sheet->end_date?->format('Y-m-d'),
            'first_day' => $daysWorked->min(),
            'last_day' => $daysWorked->max(),
            'rows_count' => $sheet->items->count(),
            'created_at' => $sheet->created_at?->toIso8601String(),
            'job' => $sheet->job ? $this->jobSummary($sheet->job) : ['id' => null, 'number' => null, 'name' => null, 'client' => null],
            'people' => $sheet->items->map(fn ($item) => $this->promoterId($item) ?? 'item-'.$item->id)->unique()->count(),
            'net' => $net,
            'coordination' => $coordination,
            // Net already includes allowances, so they must not be added a second time here
            // (SalarySheet::getGrandTotalAttribute does add them again).
            'payout' => $net + $coordination,
        ];
    }

    private function row(EmployersSalarySheetItem $item, ?Promoter $promoter, ?int $coordinatorId): array
    {
        return [
            'id' => $item->id,
            'no' => $item->no,
            'promoter_id' => $this->promoterId($item),
            'position_id' => $item->position_id,
            'coordinator_id' => $coordinatorId,
            'name' => $promoter?->promoter_name ?? $item->attendance_data['promoter_name'] ?? null,
            'position' => $item->position?->position_name ?? $item->attendance_data['position'] ?? null,
            'location' => $item->location,
            'attendance' => (object) array_map('floatval', $item->daily_attendance),
            'days' => (float) $item->attendance_total,
            'attendance_amount' => (float) $item->attendance_amount,
            'base' => (float) $item->base_amount,
            'food' => (float) $item->food_allowance,
            'accommodation' => (float) $item->accommodation_allowance,
            'allowances' => (object) array_map('floatval', is_array($item->allowances_data) ? $item->allowances_data : []),
            'expenses' => (float) $item->expenses,
            'hold' => (float) $item->hold_for_weeks,
            'net' => (float) $item->net_amount,
            'coordinator' => $item->coordinator_name,
            'coordination' => (float) $item->coordinator_amount,
            'coordinator_bank' => $this->bankLine($item->coordinator_bank_name, $item->coordinator_bank_branch, $item->coordinator_account_number),
            'bank' => $this->promoterBank($promoter),
        ];
    }

    private function promoterBank(?Promoter $promoter): array
    {
        return [
            'name' => $promoter?->bank_name,
            'branch' => $promoter?->bank_branch_name,
            'account' => $promoter?->bank_account_number,
        ];
    }

    private function bankLine(?string ...$parts): string
    {
        return implode(', ', array_filter($parts));
    }

    private function promoterId(EmployersSalarySheetItem $item): ?int
    {
        $id = $item->promoter_id ?: ($item->attendance_data['promoter_id'] ?? null);

        return $id ? (int) $id : null;
    }
}
