<?php

namespace App\Http\Controllers;

use App\Models\Client;
use App\Models\Coordinator;
use App\Models\Job;
use App\Models\Promoter;
use App\Models\PromoterPosition;
use App\Models\User;
use Illuminate\Support\Collection;

/**
 * The lists on the desktop app's Event tab. They are added to and edited on the website.
 */
class DesktopListController extends Controller
{
    /** List name => what the permissions call it. */
    public const LISTS = [
        'brands' => 'clients',
        'reporters' => 'reporters',
        'officers' => 'officers',
        'coordinators' => 'coordinators',
        'promoters' => 'promoters',
        'positions' => 'promoter positions',
        'jobs' => 'jobs',
    ];

    public function __construct()
    {
        $this->middleware('auth');
    }

    public function show(string $list)
    {
        abort_unless(auth()->user()->can('view '.self::LISTS[$list]), 403);

        return response()->json(['rows' => match ($list) {
            'brands' => $this->brands(),
            'reporters' => $this->users('reporter'),
            'officers' => $this->users('officer'),
            'coordinators' => $this->coordinators(),
            'promoters' => $this->promoters(),
            'positions' => $this->positions(),
            'jobs' => $this->jobs(),
        }]);
    }

    /**
     * What a user may do with each list.
     */
    public static function access(User $user): array
    {
        return array_map(fn (string $name) => [
            'view' => $user->can("view {$name}"),
            'create' => $user->can("create {$name}"),
            'edit' => $user->can("edit {$name}"),
        ], self::LISTS);
    }

    private function brands(): Collection
    {
        return Client::orderBy('name')->get()->map(fn ($client) => [
            'id' => $client->id,
            'name' => $client->name,
            'code' => $client->short_code,
            'email' => $client->email,
            'phone' => $client->phone,
            'company' => $client->company_name,
            'contact' => $client->contact_person,
            'status' => $client->status,
        ]);
    }

    private function users(string $role): Collection
    {
        return User::role($role)->orderBy('name')->get()->map(fn ($user) => [
            'id' => $user->id,
            'name' => $user->name,
            'email' => $user->email,
        ]);
    }

    private function coordinators(): Collection
    {
        return Coordinator::orderBy('coordinator_name')->get()->map(fn ($coordinator) => [
            'id' => $coordinator->id,
            'code' => $coordinator->coordinator_id,
            'name' => $coordinator->coordinator_name,
            'nic' => $coordinator->nic_no,
            'phone' => $coordinator->phone_no,
            'bank' => $coordinator->bank_name,
            'account' => $coordinator->account_number,
            'status' => $coordinator->status,
        ]);
    }

    private function promoters(): Collection
    {
        return Promoter::with('position')->orderBy('promoter_name')->get()->map(fn ($promoter) => [
            'id' => $promoter->id,
            'code' => $promoter->promoter_id,
            'name' => $promoter->promoter_name,
            'position' => $promoter->position?->position_name,
            'nic' => $promoter->identity_card_no,
            'phone' => $promoter->phone_no,
            'bank' => $promoter->bank_name,
            'account' => $promoter->bank_account_number,
            'status' => $promoter->status,
        ]);
    }

    private function positions(): Collection
    {
        return PromoterPosition::orderBy('position_name')->get()->map(fn ($position) => [
            'id' => $position->id,
            'name' => $position->position_name,
            'description' => $position->description,
            'status' => $position->status,
        ]);
    }

    private function jobs(): Collection
    {
        return Job::with(['client', 'officer', 'reporter'])->orderByDesc('id')->get()->map(fn ($job) => [
            'id' => $job->id,
            'number' => $job->job_number,
            'name' => $job->job_name,
            'client' => $job->client?->name,
            'officer' => $job->officer?->name,
            'reporter' => $job->reporter?->name,
            'status' => $job->status,
            'start_date' => $job->start_date?->format('Y-m-d'),
        ]);
    }
}
