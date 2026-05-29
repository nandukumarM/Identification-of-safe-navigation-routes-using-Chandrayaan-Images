"""
generate_aco_static.py
Run the ACO algorithm headlessly and save the 4 output plots as PNG files
into the 'aco_output/' folder, ready to be served by the web dashboard.
"""

import matplotlib
matplotlib.use('Agg')          # non-interactive backend — no window needed
import matplotlib.pyplot as plt
import numpy as np
import random
import math
import os
import rasterio
from rasterio.transform import from_origin

# ── Parameters ─────────────────────────────────────────────────────────────
NUM_ANTS       = 120
MAX_ITERATIONS = 400
ALPHA          = 1.0
BETA           = 3.0
RHO            = 0.05
Q              = 20
GRID_SIZE      = 40
PHEROMONE_INIT = 1.0
RESET_INTERVAL = 500  # High to allow convergence

OUTPUT_DIR = 'aco_output'
os.makedirs(OUTPUT_DIR, exist_ok=True)

# ── Load DTM ────────────────────────────────────────────────────────────────
print("Loading DTM...")
with rasterio.open('Clipped_DTM.tif') as src:
    elevation_map = src.read(1)
    transform     = src.transform

height, width = elevation_map.shape
res_x, res_y  = transform[0], -transform[4]
x_coords = np.arange(transform[2], transform[2] + width  * res_x,  res_x)
y_coords = np.arange(transform[5], transform[5] - height * res_y, -res_y)

# ── Slope ───────────────────────────────────────────────────────────────────
def compute_slope(em):
    gx, gy = np.gradient(em)
    return np.clip(np.sqrt(gx**2 + gy**2), 0, 1)

slope_map = compute_slope(elevation_map)
pheromone_grid = np.ones_like(elevation_map) * PHEROMONE_INIT

# Fixed start / goal 
start_position = np.array([x_coords[int(width*0.1)], y_coords[int(height*0.9)]])  
goal_position  = np.array([x_coords[int(width*0.9)], y_coords[int(height*0.1)]])  

# ── Helpers ─────────────────────────────────────────────────────────────────
def coord_to_index(x, y):
    col = int((x - transform[2]) / res_x)
    row = int((transform[5] - y) / res_y)
    return row, col

def get_val(grid, x, y):
    r, c = coord_to_index(x, y)
    if 0 <= r < height and 0 <= c < width:
        return grid[r, c]
    return 0

def update_pheromone(x, y, val):
    r, c = coord_to_index(x, y)
    if 0 <= r < height and 0 <= c < width:
        pheromone_grid[r, c] += val

def evaporate():
    global pheromone_grid
    pheromone_grid *= (1 - RHO)

# ── Ant ─────────────────────────────────────────────────────────────────────
class Ant:
    def __init__(self, start, goal, follow=False):
        self.position   = start.copy()
        self.path       = [start.copy()]
        self.visited    = {coord_to_index(start[0], start[1])}
        self.reached    = False
        self.goal       = goal
        self.follow     = follow

    def move(self):
        if self.reached:
            return
        moves = self._possible_moves()
        if not moves:
            # stuck? reset locally
            self.visited = {coord_to_index(self.path[0][0], self.path[0][1])}
            self.position = self.path[0].copy()
            self.path = [self.position.copy()]
            return
        nxt = self._select(moves)
        self.position = nxt
        self.path.append(nxt.copy())
        self.visited.add(coord_to_index(nxt[0], nxt[1]))
        if np.linalg.norm(self.position - self.goal) < GRID_SIZE * 1.5:
            for pt in self.path:
                update_pheromone(pt[0], pt[1], Q)
            self.reached = True

    def _possible_moves(self):
        moves = []
        for angle in range(0, 360, 45):
            rad = math.radians(angle)
            x = self.position[0] + GRID_SIZE * math.cos(rad)
            y = self.position[1] + GRID_SIZE * math.sin(rad)
            r, c = coord_to_index(x, y)
            if 0 <= r < height and 0 <= c < width and (r, c) not in self.visited:
                moves.append(np.array([x, y]))
        return moves

    def _select(self, moves):
        if not self.follow:
            return random.choice(moves)
        probs, total = [], 0.0
        for m in moves:
            ph   = get_val(pheromone_grid, m[0], m[1])
            dist = np.linalg.norm(m - self.goal)
            elev = get_val(elevation_map, m[0], m[1])
            slp  = get_val(slope_map, m[0], m[1])
            # Safety factor: prefer lower slopes and stable elevations
            sf   = 1.0 / (1.0 + slp * 10) 
            h    = 1.0 / (dist + 0.1)
            p    = (ph**ALPHA) * (h**BETA) * sf
            probs.append(p); total += p
        if total == 0:
            return random.choice(moves)
        r = random.uniform(0, total); cum = 0.0
        for i, p in enumerate(probs):
            cum += p
            if cum >= r:
                return moves[i]
        return random.choice(moves)

# ── Run ACO ─────────────────────────────────────────────────────────────────
print("Running ACO (Stronger Convergence)...")
best_path   = None
best_length = float('inf')
all_paths   = []

def make_ants(follow=False):
    fwd = [Ant(start_position, goal_position, follow) for _ in range(NUM_ANTS // 2)]
    bwd = [Ant(goal_position,  start_position, follow) for _ in range(NUM_ANTS // 2)]
    return fwd, bwd

fwd_ants, bwd_ants = make_ants(follow=True) # start with heuristic at least
iter_count = 0

for iteration in range(MAX_ITERATIONS):
    for ant in fwd_ants + bwd_ants:
        ant.move()

    # Meeting Check
    for fa in fwd_ants:
        for ba in bwd_ants:
            # Only check recent few positions for performance
            fa_tail = fa.path[-3:]
            ba_tail = ba.path[-3:]
            for i, fp in enumerate(fa_tail):
                for j, bp in enumerate(ba_tail):
                    if np.linalg.norm(fp - bp) < GRID_SIZE * 1.5:
                        # Reconstruct full path
                        # fa_tail[i] is fa.path[len(fa.path)-3+i]
                        idx_f = len(fa.path) - 3 + i
                        idx_b = len(ba.path) - 3 + j
                        cpath = fa.path[:idx_f+1] + ba.path[:idx_b][::-1]
                        pl = np.sum(np.linalg.norm(np.diff(cpath, axis=0), axis=1))
                        if pl < best_length:
                            best_length = pl
                            best_path   = np.array(cpath)
                            # REINFORCE
                            for pt in cpath:
                                update_pheromone(pt[0], pt[1], Q * 3)

    evaporate()
    if iteration % 50 == 0:
        found_str = f"{best_length:.1f}" if best_path is not None else "None"
        print(f"  Iteration {iteration}/{MAX_ITERATIONS} | Best Path: {found_str}")

# Collect remaining ant paths
for ant in fwd_ants + bwd_ants:
    if len(ant.path) > 1:
        all_paths.append(np.array(ant.path))

print(f"Done. Best path length: {best_length:.2f}")

# ── Style ────────────────────────────────────────────────────────────────────
plt.style.use('dark_background')
FIGBG  = '#020208'
AXBG   = '#060614'
ACCENT = '#00d4ff'

def style_ax(ax, title):
    ax.set_facecolor(AXBG)
    ax.tick_params(colors='#4a6fa0', labelsize=7)
    for sp in ax.spines.values():
        sp.set_edgecolor('#1a2a4a')
    ax.set_title(title, color=ACCENT, fontsize=10, fontweight='bold',
                 fontfamily='monospace', pad=8)

# ─── Plot 1: Optimal Path ───────────────────────────────────────────────────
print("Saving plot 1/4: Optimal Path...")
fig1, ax = plt.subplots(figsize=(8, 6), facecolor=FIGBG)
style_ax(ax, 'OPTIMAL PATH — ACO RESULT')
ax.contourf(x_coords, y_coords, elevation_map, levels=18, cmap='plasma', alpha=0.55)
cs = ax.contour(x_coords, y_coords, slope_map, levels=10, cmap='Greens', alpha=0.4)
if best_path is not None:
    ax.plot(best_path[:, 0], best_path[:, 1], color='#39ff14', linewidth=2.4,
            label='Optimal Path', zorder=5)
ax.plot(*start_position, 'o', color='#39ff14', markersize=10, label='Start', zorder=6)
ax.plot(*goal_position,  'o', color='#ffd700', markersize=10, label='Goal',  zorder=6)
ax.legend(facecolor='#0a0a1a', edgecolor='#1a2a4a', labelcolor='white', fontsize=8)
ax.set_xlabel('X Coordinate', color='#4a6fa0', fontsize=8)
ax.set_ylabel('Y Coordinate', color='#4a6fa0', fontsize=8)
plt.tight_layout()
fig1.savefig(os.path.join(OUTPUT_DIR, 'plot1_optimal_path.png'), dpi=130,
             bbox_inches='tight', facecolor=FIGBG)
plt.close(fig1)

# ─── Plot 2: All Ant Trails ─────────────────────────────────────────────────
print("Saving plot 2/4: All Ant Trails...")
fig2, ax = plt.subplots(figsize=(8, 6), facecolor=FIGBG)
style_ax(ax, 'ALL ANT TRAILS — EXPLORATION MAP')
ax.contourf(x_coords, y_coords, elevation_map, levels=18, cmap='coolwarm', alpha=0.35)
for trail in all_paths:
    ax.plot(trail[:, 0], trail[:, 1], color='#00d4ff', linewidth=0.4, alpha=0.25)
if best_path is not None:
    ax.plot(best_path[:, 0], best_path[:, 1], color='#39ff14', linewidth=2.4,
            label='Best Path', zorder=5)
ax.plot(*start_position, 'o', color='#39ff14', markersize=10, zorder=6)
ax.plot(*goal_position,  'o', color='#ffd700', markersize=10, zorder=6)
ax.set_xlabel('X Coordinate', color='#4a6fa0', fontsize=8)
ax.set_ylabel('Y Coordinate', color='#4a6fa0', fontsize=8)
plt.tight_layout()
fig2.savefig(os.path.join(OUTPUT_DIR, 'plot2_ant_trails.png'), dpi=130,
             bbox_inches='tight', facecolor=FIGBG)
plt.close(fig2)

# ─── Plot 3: Pheromone Heatmap ──────────────────────────────────────────────
print("Saving plot 3/4: Pheromone Heatmap...")
fig3, ax = plt.subplots(figsize=(8, 6), facecolor=FIGBG)
style_ax(ax, 'PHEROMONE HEATMAP')
im = ax.imshow(pheromone_grid, cmap='hot', interpolation='bilinear', aspect='auto',
               extent=[x_coords.min(), x_coords.max(), y_coords.min(), y_coords.max()])
cbar = fig3.colorbar(im, ax=ax, fraction=0.03, pad=0.02)
cbar.ax.tick_params(colors='#4a6fa0', labelsize=7)
cbar.set_label('Pheromone Level', color='#4a6fa0', fontsize=8)
ax.contour(x_coords, y_coords, slope_map, levels=8, cmap='Greens', alpha=0.4)
ax.plot(*start_position, 'o', color='#39ff14', markersize=9, zorder=5)
ax.plot(*goal_position,  'o', color='#ffd700', markersize=9, zorder=5)
ax.set_xlabel('X Coordinate', color='#4a6fa0', fontsize=8)
ax.set_ylabel('Y Coordinate', color='#4a6fa0', fontsize=8)
plt.tight_layout()
fig3.savefig(os.path.join(OUTPUT_DIR, 'plot3_pheromone_heatmap.png'), dpi=130,
             bbox_inches='tight', facecolor=FIGBG)
plt.close(fig3)

# ─── Plot 4: Elevation Profile ──────────────────────────────────────────────
print("Saving plot 4/4: Elevation Profile...")
fig4, ax = plt.subplots(figsize=(8, 4), facecolor=FIGBG)
style_ax(ax, 'OPTIMAL PATH — ELEVATION PROFILE')
if best_path is not None:
    distances  = np.linspace(0, 1, len(best_path))
    elevations = [get_val(elevation_map, x, y) for x, y in best_path]
    ax.fill_between(distances, elevations, alpha=0.18, color=ACCENT)
    ax.plot(distances, elevations, color=ACCENT, linewidth=2, label='Elevation')
    ax.set_xlim(0, 1)
    ax.set_ylim(elevation_map.min(), elevation_map.max())
    ax.set_xlabel('Normalised Distance Along Path', color='#4a6fa0', fontsize=8)
    ax.set_ylabel('Elevation (m)',                  color='#4a6fa0', fontsize=8)
    ax.legend(facecolor='#0a0a1a', edgecolor='#1a2a4a', labelcolor='white', fontsize=8)
else:
    ax.text(0.5, 0.5, 'No path found', ha='center', va='center', color='#4a6fa0')
plt.tight_layout()
fig4.savefig(os.path.join(OUTPUT_DIR, 'plot4_elevation_profile.png'), dpi=130,
             bbox_inches='tight', facecolor=FIGBG)
plt.close(fig4)

print("\nAll 4 plots saved to '" + OUTPUT_DIR + "/'")
print("   Refresh the web dashboard and open Path Analysis -> Static View.")
