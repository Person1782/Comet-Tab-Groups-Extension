"""Fit a regularized discriminant metric from same-purpose and different-purpose pairs."""
import hashlib
from collections import Counter

import numpy as np


def candidates(base, rows, names, gradient_weight):
    width=base.shape[1]
    within=np.zeros((width,width))
    between=np.zeros_like(within)
    consumed=Counter()
    for start in range(0,len(rows),4096):
        batch=rows[start:start+4096]
        # Each new paired window observation contributes to the two covariance
        # estimates. Scale the rarer email observations as in the gradient fit.
        importance=np.sqrt(np.where(batch[:,3]==1,3.,1.)).reshape(-1,1)
        delta=(base[batch[:,0]]-base[batch[:,1]])*importance
        pos,neg=delta[batch[:,2]==1],delta[batch[:,2]==0]
        within+=pos.T@pos
        between+=neg.T@neg
        consumed.update(names[start:start+len(batch)])
    if set(consumed.values())!={12}:
        raise ValueError('The discriminant fit did not receive twelve pairs per window.')
    coverage={'consumed_observations':sum(consumed.values()),
              'by_family_windows':dict(Counter(name.split('-')[1] for name in consumed)),
              'sorted_window_ids_sha256':hashlib.sha256(('\n'.join(sorted(consumed))+'\n').encode()).hexdigest()}
    active=np.unique(rows[:,:2])
    def typical(w):
        return float(np.mean(np.sum((base[active]@w.T)**2,axis=1)))**.5
    grad=gradient_weight/typical(gradient_weight)
    for ridge in [.35,1.,3.]:
        factor=np.linalg.cholesky(within+np.eye(width)*(np.trace(within)/width)*ridge)
        inverse=np.linalg.inv(factor)
        _,directions=np.linalg.eigh(inverse@between@inverse.T)
        for rank in [48,96,144]:
            discriminant=(directions[:,-rank:].T@inverse).astype(np.float32)
            discriminant/=typical(discriminant)
            for share in [0.,.25,.5]:
                weights=discriminant
                if share:
                    weights=np.concatenate([discriminant*np.sqrt(1-share),grad*np.sqrt(share)]).astype(np.float32)
                yield {'family':'regularized_pair_discriminant','ridge':ridge,'rank':rank,'gradient_share':share},weights,coverage
