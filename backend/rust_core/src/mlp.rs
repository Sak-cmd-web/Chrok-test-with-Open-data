use serde::Deserialize;

#[derive(Clone, Deserialize)]
pub struct MlpLayer {
    pub w: Vec<Vec<f64>>,
    pub b: Vec<f64>,
}

/// Fast zero-dependency ReLU Multi-Layer Perceptron inference engine in Rust.
#[derive(Clone, Deserialize)]
pub struct MlpModel {
    pub x_mean: Vec<f64>,
    pub x_std: Vec<f64>,
    pub layers: Vec<MlpLayer>,
}

impl MlpModel {
    pub fn predict(&self, input: &[f64]) -> Vec<f64> {
        let mut h = [0.0_f64; 32];
        let mut next = [0.0_f64; 32];
        let in_len = input.len().min(32);
        for i in 0..in_len {
            let m = self.x_mean.get(i).copied().unwrap_or(0.0);
            let s = self.x_std.get(i).copied().unwrap_or(1.0);
            h[i] = (input[i] - m) / s;
        }
        let mut cur_dim = in_len;

        let last = self.layers.len().saturating_sub(1);
        for (li, layer) in self.layers.iter().enumerate() {
            let out_dim = layer.b.len().min(32);
            for j in 0..out_dim {
                let mut sum = layer.b[j];
                for i in 0..cur_dim {
                    sum += h[i] * layer.w[i][j];
                }
                next[j] = if li < last { sum.max(0.0) } else { sum };
            }
            h[..out_dim].copy_from_slice(&next[..out_dim]);
            cur_dim = out_dim;
        }
        h[..cur_dim].to_vec()
    }

    #[inline]
    pub fn predict_scalar(&self, input: &[f64]) -> f64 {
        let mut h = [0.0_f64; 32];
        let mut next = [0.0_f64; 32];
        let in_len = input.len().min(32);
        for i in 0..in_len {
            let m = self.x_mean.get(i).copied().unwrap_or(0.0);
            let s = self.x_std.get(i).copied().unwrap_or(1.0);
            h[i] = (input[i] - m) / s;
        }
        let mut cur_dim = in_len;
        let last = self.layers.len().saturating_sub(1);
        for (li, layer) in self.layers.iter().enumerate() {
            let out_dim = layer.b.len().min(32);
            for j in 0..out_dim {
                let mut sum = layer.b[j];
                for i in 0..cur_dim {
                    sum += h[i] * layer.w[i][j];
                }
                next[j] = if li < last { sum.max(0.0) } else { sum };
            }
            h[..out_dim].copy_from_slice(&next[..out_dim]);
            cur_dim = out_dim;
        }
        if cur_dim > 0 { h[0] } else { 0.0 }
    }

    #[inline]
    pub fn predict_pair(&self, input: &[f64]) -> (f64, f64) {
        let mut h = [0.0_f64; 32];
        let mut next = [0.0_f64; 32];
        let in_len = input.len().min(32);
        for i in 0..in_len {
            let m = self.x_mean.get(i).copied().unwrap_or(0.0);
            let s = self.x_std.get(i).copied().unwrap_or(1.0);
            h[i] = (input[i] - m) / s;
        }
        let mut cur_dim = in_len;
        let last = self.layers.len().saturating_sub(1);
        for (li, layer) in self.layers.iter().enumerate() {
            let out_dim = layer.b.len().min(32);
            for j in 0..out_dim {
                let mut sum = layer.b[j];
                for i in 0..cur_dim {
                    sum += h[i] * layer.w[i][j];
                }
                next[j] = if li < last { sum.max(0.0) } else { sum };
            }
            h[..out_dim].copy_from_slice(&next[..out_dim]);
            cur_dim = out_dim;
        }
        (
            if cur_dim > 0 { h[0] } else { 0.0 },
            if cur_dim > 1 { h[1] } else { 0.0 },
        )
    }
}
